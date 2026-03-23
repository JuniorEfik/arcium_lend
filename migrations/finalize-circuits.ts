/**
 * Finalize Circuits — Uploads and finalizes computation definitions
 *
 * Run this to fix "ComputationDefinitionNotCompleted" errors on borrow.
 * The comp defs must be initialized first (via deploy). This script
 * uploads the circuit bytecode and finalizes each comp def.
 *
 * Usage (from project root):
 *   yarn finalize-circuits
 *   # or
 *   npx ts-node migrations/finalize-circuits.ts
 *
 * Prerequisites:
 *   - arcium build (generates build/*.arcis)
 *   - solana config set --url devnet
 *   - Wallet with 2+ SOL (circuit uploads need rent for ~1.3 SOL per resize tx)
 *
 * If airdrop is rate limited: https://faucet.solana.com (paste wallet address)
 */

import * as anchor from "@coral-xyz/anchor";
import { Keypair, Connection, clusterApiUrl, PublicKey } from "@solana/web3.js";
import { getMXEAccAddress, uploadCircuit } from "@arcium-hq/client";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

const PROGRAM_ID = process.env.LENDING_POOL_PROGRAM_ID ?? "7zNrbDMS4MQY19CYnvkUiGv64PdHvXtpSMfQBAPRWBw8";

function loadWallet(p: string): Keypair {
  const resolved = path.resolve(p.replace("~", os.homedir()));
  return Keypair.fromSecretKey(
    new Uint8Array(JSON.parse(fs.readFileSync(resolved, "utf8")))
  );
}

async function main() {
  const cluster = process.env.ANCHOR_PROVIDER_URL ?? process.env.SOLANA_RPC_URL ?? clusterApiUrl("devnet");
  const walletPath = process.env.ANCHOR_WALLET ?? path.join(os.homedir(), ".config", "solana", "id.json");
  const keypair = loadWallet(walletPath);
  const wallet = new anchor.Wallet(keypair);
  const connection = new Connection(cluster, "confirmed");
  const provider = new anchor.AnchorProvider(connection, wallet, { commitment: "confirmed" });
  anchor.setProvider(provider);

  const balance = await connection.getBalance(keypair.publicKey);
  // Resize phase needs ~2+ SOL; upload phase only needs tx fees (~0.01 SOL per circuit).
  // Use 0.5 SOL minimum so we can retry after a partial run (e.g. resize done, upload pending).
  const minLamports = 500_000_000; // 0.5 SOL

  console.log("\n═══════════════════════════════════════════════════");
  console.log(" Finalize Circuits");
  console.log(`  Program: ${PROGRAM_ID}`);
  console.log(`  Cluster: ${provider.connection.rpcEndpoint}`);
  console.log(`  Wallet:  ${keypair.publicKey.toBase58()} (${(balance / 1e9).toFixed(3)} SOL)`);
  console.log("═══════════════════════════════════════════════════\n");

  if (balance < minLamports) {
    console.error(`  Insufficient SOL. Need at least 0.5 SOL (2+ SOL for full resize phase).`);
    console.error(`  Get more: solana airdrop 2 -u devnet`);
    console.error(`  Or use a devnet faucet: https://faucet.solana.com/\n`);
    process.exit(1);
  }

  const programId = new PublicKey(PROGRAM_ID);
  const mxeAccount = getMXEAccAddress(programId);

  const circuits = ["check_ltv", "authorize_liquidation", "compute_credit_score"];
  const buildDir = path.join(__dirname, "../build");

  for (const name of circuits) {
    const circuitPath = path.join(buildDir, `${name}.arcis`);
    if (!fs.existsSync(circuitPath)) {
      console.log(`  ✗ ${name}: missing ${circuitPath} — run 'arcium build' first`);
      continue;
    }

    try {
      const rawCircuit = new Uint8Array(fs.readFileSync(circuitPath));
      // Chunk size 25 to avoid 429 rate limits on public devnet RPC
      const sigs = await uploadCircuit(
        provider,
        name,
        programId,
        rawCircuit,
        true,
        25,
        { commitment: "confirmed" }
      );
      if (sigs.length > 0) {
        console.log(`  ✓ ${name}: uploaded and finalized`);
        console.log(`    sigs: ${sigs.join(", ")}`);
      } else {
        console.log(`  ↳ ${name}: already finalized (skipped)`);
      }
    } catch (err: any) {
      const msg = err?.message ?? String(err);
      const logs = (err?.logs ?? (err as any)?.transactionLogs) ?? [];
      const logsStr = Array.isArray(logs) ? logs.join("\n") : String(logs);

      if (msg.includes("OnchainFinalized") || msg.includes("skipped")) {
        console.log(`  ↳ ${name}: already finalized`);
      } else if (msg.includes("insufficient lamports") || logsStr.includes("insufficient lamports")) {
        const match = logsStr.match(/Transfer: insufficient lamports (\d+), need (\d+)/);
        const needSol = match ? ` (need ~${(parseInt(match[2], 10) / 1e9).toFixed(2)} SOL per resize step)` : "";
        console.error(`  ✗ ${name}: Insufficient SOL for circuit upload${needSol}.`);
        console.error(`     Each resize tx uses ~18 account extensions (~1.3 SOL total). Get 2+ SOL:`);
        console.error(`     - solana airdrop 2 -u devnet`);
        console.error(`     - https://faucet.solana.com (paste wallet address)`);
        process.exit(1);
      } else {
        console.error(`  ✗ ${name}: ${msg}`);
        if (logsStr) console.error(`     Logs: ${logsStr}`);
        throw err;
      }
    }
  }

  console.log("\n  Done. Try borrowing again.\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
