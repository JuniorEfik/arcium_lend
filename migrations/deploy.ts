/**
 * ArciumLend Deployment Script
 *
 * Deploys the lending_pool Anchor program to the configured cluster
 * and initializes all on-chain accounts required for operation.
 *
 * Usage:
 *   arcium deploy --cluster devnet     # Deploy to devnet
 *   arcium deploy --cluster mainnet    # Deploy to mainnet
 *
 * After deployment, update:
 *   - Arcium.toml  → programs.devnet.lending_pool
 *   - frontend/.env.local → NEXT_PUBLIC_LENDING_POOL_PROGRAM_ID
 */

import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import { PublicKey, Keypair, SystemProgram, ComputeBudgetProgram } from "@solana/web3.js";
import {
  getMXEAccAddress,
  getCompDefAccAddress,
  getCompDefAccOffset,
  getLookupTableAddress,
  getArciumProgram,
  uploadCircuit,
} from "@arcium-hq/client";
import * as os from "os";
import * as fs from "fs";
import * as path from "path";

module.exports = async function (provider: anchor.AnchorProvider) {
  anchor.setProvider(provider);

  // Load program from IDL explicitly (workspace can use cached IDL without init_pool_vault)
  const idlPath = path.join(__dirname, "../target/idl/lending_pool.json");
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8"));
  const program = new Program(idl, provider);
  const deployer = (provider.wallet as any).payer as Keypair;

  console.log("\n═══════════════════════════════════════════════════");
  console.log(" ArciumLend Deployment");
  console.log(`  Cluster:  ${provider.connection.rpcEndpoint}`);
  console.log(`  Program:  ${program.programId.toString()}`);
  console.log(`  Deployer: ${deployer.publicKey.toString()}`);
  console.log("═══════════════════════════════════════════════════\n");

  const mxeAccount = getMXEAccAddress(program.programId);

  // Fetch the MXE account to get its lut_offset_slot for computing the LUT address
  const arciumProgram = getArciumProgram(provider);
  const mxeAccInfo = await (arciumProgram.account as any).mxeAccount.fetch(mxeAccount);
  const addressLookupTable = getLookupTableAddress(
    program.programId,
    new BN(mxeAccInfo.lutOffsetSlot.toString())
  );

  console.log(`  MXE Account:           ${mxeAccount.toString()}`);
  console.log(`  Address Lookup Table:  ${addressLookupTable.toString()}\n`);

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 1: Initialize computation definitions for all 4 MPC circuits.
  // Each call uploads the circuit interface to the blockchain so the
  // Arcium cluster knows how to handle computation requests.
  // ─────────────────────────────────────────────────────────────────────────

  // check_health_factor comp def skipped: cluster CU limit. Health monitoring uses
  // queue_health_check which reuses the check_ltv circuit instead.
  const circuits = [
    { name: "compute_credit_score",    method: "initComputeCreditScoreCompDef" },
    { name: "check_ltv",               method: "initCheckLtvCompDef" },
    { name: "authorize_liquidation",   method: "initAuthorizeLiquidationCompDef" },
  ];

  for (const circuit of circuits) {
    const compDefOffset = Buffer.from(getCompDefAccOffset(circuit.name)).readUInt32LE();
    const compDefAccount = getCompDefAccAddress(program.programId, compDefOffset);

    // Check if already initialized
    const existing = await provider.connection.getAccountInfo(compDefAccount);
    if (existing) {
      console.log(`  ↳ ${circuit.name}: already initialized`);
      continue;
    }

    try {
      const sig = await (program.methods as any)[circuit.method]()
        .accounts({ mxeAccount, compDefAccount, addressLookupTable })
        .rpc({ commitment: "confirmed" });

      console.log(`  ✓ ${circuit.name} comp def initialized`);
      console.log(`    sig: ${sig}`);
    } catch (err: any) {
      console.error(`  ✗ Failed to initialize ${circuit.name}:`, err.message);
      throw err;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 1b: Upload circuits (SKIP when using offchain — comp defs created with
  // CircuitSource::OffChain are completed at init; no ~30 SOL upload needed).
  // Set CIRCUIT_BASE_URL at build time to use offchain and reduce redeploy cost.
  // ─────────────────────────────────────────────────────────────────────────

  const useOffchain = !!process.env.CIRCUIT_BASE_URL;
  if (useOffchain) {
    console.log("  ↳ Offchain circuits enabled — skipping upload (CIRCUIT_BASE_URL set)");
  } else {
    const buildDir = path.join(__dirname, "../build");
    for (const circuit of circuits) {
      const circuitPath = path.join(buildDir, `${circuit.name}.arcis`);
      if (!fs.existsSync(circuitPath)) {
        console.log(`  ↳ ${circuit.name}: skip (no build/${circuit.name}.arcis — run arcium build)`);
        continue;
      }

      try {
        const rawCircuit = new Uint8Array(fs.readFileSync(circuitPath));
        const sigs = await uploadCircuit(
          provider as anchor.AnchorProvider,
          circuit.name,
          program.programId,
          rawCircuit,
          true,
          500,
          { commitment: "confirmed" }
        );
        if (sigs.length > 0) {
          console.log(`  ✓ ${circuit.name}: circuit uploaded and finalized`);
          console.log(`    sigs: ${sigs.join(", ")}`);
        }
      } catch (err: any) {
        if (err.message?.includes("OnchainFinalized") || err.message?.includes("already")) {
          console.log(`  ↳ ${circuit.name}: already finalized`);
        } else {
          console.error(`  ✗ Failed to upload/finalize ${circuit.name}:`, err.message);
          throw err;
        }
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 2: Initialize the Pool State singleton.
  // Sets protocol parameters: LTV thresholds, liquidation bonus, base rate.
  // ─────────────────────────────────────────────────────────────────────────

  const [poolStatePDA] = PublicKey.findProgramAddressSync(
    [Buffer.from("pool_state")],
    program.programId
  );

  // USDC devnet mint (from frontend config)
  const USDC_MINT = new PublicKey(
    "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"
  );

  const existingPool = await provider.connection.getAccountInfo(poolStatePDA);
  if (existingPool) {
    console.log("\n  ↳ Pool state already initialized");
  } else {
    const sig = await (program.methods as any)
      .initPool(
        75,          // LTV warning at 75%
        85,          // LTV critical at 85%
        5,           // 5% liquidation bonus
        new BN(500)  // 5% annual base rate (500 bps)
      )
      .accounts({
        authority: deployer.publicKey,
        pool: poolStatePDA,
        mxeAccount,
        systemProgram: SystemProgram.programId,
      })
      .rpc({ commitment: "confirmed" });

    console.log("\n  ✓ Pool state initialized");
    console.log(`    sig: ${sig}`);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 2b: Initialize pool vault for USDC collateral (required before first deposit).
  // ─────────────────────────────────────────────────────────────────────────

  const [poolVaultPDA] = PublicKey.findProgramAddressSync(
    [Buffer.from("pool"), USDC_MINT.toBuffer()],
    program.programId
  );

  const existingVault = await provider.connection.getAccountInfo(poolVaultPDA);
  if (existingVault) {
    console.log("  ↳ Pool vault (USDC) already initialized");
  } else {
    try {
      const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
      const ix = (program.instruction as any).initPoolVault({
        accounts: {
          authority: deployer.publicKey,
          pool: poolStatePDA,
          collateralMint: USDC_MINT,
          poolVault: poolVaultPDA,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        },
      });
      const { Transaction } = await import("@solana/web3.js");
      const tx = new Transaction().add(ix);
      const sig = await provider.sendAndConfirm(tx, [deployer], { commitment: "confirmed" });
      console.log("  ✓ Pool vault (USDC) initialized");
      console.log(`    sig: ${sig}`);
    } catch (err: any) {
      console.error("  ✗ Failed to initialize pool vault:", err.message);
      throw err;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 3: Write deployment addresses to frontend .env.local
  // ─────────────────────────────────────────────────────────────────────────

  const envPath = path.join(__dirname, "../frontend/.env.local");
  const envContent = [
    `NEXT_PUBLIC_LENDING_POOL_PROGRAM_ID=${program.programId.toString()}`,
    `NEXT_PUBLIC_SOLANA_CLUSTER=devnet`,
    `NEXT_PUBLIC_RPC_ENDPOINT=${provider.connection.rpcEndpoint}`,
    `NEXT_PUBLIC_ARCIUM_CLUSTER_OFFSET=456`,
  ].join("\n");

  fs.writeFileSync(envPath, envContent);
  console.log(`\n  ✓ Frontend env written to: ${envPath}`);

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 4: Copy IDL to frontend for AnchorProvider
  // ─────────────────────────────────────────────────────────────────────────

  const idlSrc  = path.join(__dirname, "../target/idl/lending_pool.json");
  const idlDest = path.join(__dirname, "../frontend/lib/idl.json");

  if (fs.existsSync(idlSrc)) {
    fs.copyFileSync(idlSrc, idlDest);
    console.log(`  ✓ IDL copied to: ${idlDest}`);
  } else {
    console.log("  ⚠ IDL not found — run `arcium build` first");
  }

  console.log("\n═══════════════════════════════════════════════════");
  console.log(" Deployment complete!");
  console.log(`  Program ID: ${program.programId.toString()}`);
  console.log("  Next steps:");
  console.log("    1. Update Arcium.toml with the program ID above");
  console.log("    2. cd frontend && npm install && npm run dev");
  console.log("    3. Update skills/*.skill.md with the program ID");
  console.log("═══════════════════════════════════════════════════\n");
};
