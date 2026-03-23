/**
 * ArciumLend — Lending Pool Integration Tests
 *
 * Tests the full lifecycle: pool init → deposit → LTV check (MXE) →
 * borrow → health factor check (MXE) → repay → withdraw.
 *
 * Runs against a local Arcium cluster by default.
 * Use `arcium test --cluster devnet` to test on devnet.
 *
 * Prerequisites:
 *   - arcium build (compiles circuits + program)
 *   - arcium localnet (starts local MPC cluster)
 *   - yarn install
 */

import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import { PublicKey, Keypair, SystemProgram } from "@solana/web3.js";
import {
  createMint,
  createAssociatedTokenAccount,
  mintTo,
  getAssociatedTokenAddress,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  RescueCipher,
  getArciumEnv,
  awaitComputationFinalization,
  getCompDefAccAddress,
  getCompDefAccOffset,
  getClusterAccAddress,
  getMXEAccAddress,
  getMempoolAccAddress,
  getExecutingPoolAccAddress,
  getComputationAccAddress,
  readKpJson,
} from "@arcium-hq/client";
import { x25519 } from "@noble/curves/ed25519";
import { randomBytes } from "crypto";
import { expect } from "chai";
import * as os from "os";
import { LendingPool } from "../target/types/lending_pool";

describe("ArciumLend — Lending Pool", () => {
  anchor.setProvider(anchor.AnchorProvider.env());

  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const program = anchor.workspace.LendingPool as Program<LendingPool>;
  const arciumEnv = getArciumEnv();

  let owner: Keypair;
  let user: Keypair;
  let collateralMint: PublicKey;
  let poolVault: PublicKey;
  let userTokenAccount: PublicKey;
  let poolStatePDA: PublicKey;
  let positionPDA: PublicKey;

  // Helper: derive PDAs
  const getPoolStatePDA = () =>
    PublicKey.findProgramAddressSync([Buffer.from("pool_state")], program.programId);
  const getUserPositionPDA = (userKey: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from("position"), userKey.toBuffer()], program.programId);
  const getPoolVaultPDA = (mint: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from("pool"), mint.toBuffer()], program.programId);

  // Helper: encrypt inputs for Arcium MXE
  async function encryptInputs(values: bigint[]): Promise<{
    ciphertext: Uint8Array;
    ciphertexts: Uint8Array[];
    pubKey: Uint8Array;
    nonce: BN;
    cipher: RescueCipher;
    nonceBytes: Buffer;
    sharedSecret: Uint8Array;
  }> {
    const mxeAccAddr = getMXEAccAddress(program.programId);
    const mxeAcc = await provider.connection.getAccountInfo(mxeAccAddr);
    if (!mxeAcc) throw new Error("MXE account not found — is the localnet running?");

    const mxePubkey = new Uint8Array(mxeAcc.data.slice(8, 40));

    const privateKey = x25519.utils.randomSecretKey();
    const pubKey = x25519.getPublicKey(privateKey);
    const sharedSecret = x25519.getSharedSecret(privateKey, mxePubkey);
    const nonceBytes = randomBytes(16);
    const cipher = new RescueCipher(sharedSecret);
    const rawCts = cipher.encrypt(values, nonceBytes);
    const ciphertexts = rawCts.map((ct) => new Uint8Array(ct));

    return {
      ciphertext: ciphertexts[0],
      ciphertexts,
      pubKey,
      nonce: new BN(Buffer.from(nonceBytes).readBigUInt64LE().toString()),
      cipher,
      nonceBytes,
      sharedSecret,
    };
  }

  before(async () => {
    owner = readKpJson(`${os.homedir()}/.config/solana/id.json`);
    user = Keypair.generate();

    // Airdrop SOL to user for transaction fees
    const sig = await provider.connection.requestAirdrop(user.publicKey, 2 * anchor.web3.LAMPORTS_PER_SOL);
    await provider.connection.confirmTransaction(sig, "confirmed");

    // Create a test collateral mint (USDC-like, 6 decimals)
    collateralMint = await createMint(
      provider.connection,
      owner,
      owner.publicKey,
      null,
      6
    );

    // Create token accounts
    [poolVault] = getPoolVaultPDA(collateralMint);
    userTokenAccount = await createAssociatedTokenAccount(
      provider.connection,
      user,
      collateralMint,
      user.publicKey
    );

    // Mint test tokens to user (10,000 USDC equivalent)
    await mintTo(
      provider.connection,
      owner,
      collateralMint,
      userTokenAccount,
      owner,
      10_000 * 1e6
    );

    // Derive main PDAs
    [poolStatePDA] = getPoolStatePDA();
    [positionPDA] = getUserPositionPDA(user.publicKey);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // PHASE 0: Initialize Computation Definitions
  // Must be called once after deployment so the MXE knows about our circuits.
  // ───────────────────────────────────────────────────────────────────────────

  it("Initializes all computation definitions", async () => {
    const mxeAccount = getMXEAccAddress(program.programId);

    for (const ix of ["CheckLtv", "CheckHealthFactor", "AuthorizeLiquidation", "ComputeCreditScore"]) {
      const methodName = `init${ix}CompDef`;
      const compDefOffset = getCompDefAccOffset(
        ix.replace(/([A-Z])/g, (m, i) => (i > 0 ? "_" : "") + m.toLowerCase()).replace(/^_/, "")
      );
      const compDefAccount = getCompDefAccAddress(program.programId, compDefOffset);

      try {
        await (program.methods as any)[methodName]()
          .accounts({ mxeAccount, compDefAccount })
          .rpc({ commitment: "confirmed" });
        console.log(`  ✓ Initialized ${ix} computation definition`);
      } catch (e: any) {
        if (e.message?.includes("already in use")) {
          console.log(`  ↳ ${ix} comp def already initialized`);
        } else {
          throw e;
        }
      }
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // PHASE 1: Pool Initialization
  // ───────────────────────────────────────────────────────────────────────────

  it("Initializes the lending pool with correct parameters", async () => {
    const mxeAccount = getMXEAccAddress(program.programId);

    await program.methods
      .initPool(
        75,    // LTV warning at 75%
        85,    // LTV critical at 85%
        5,     // 5% liquidation bonus
        new BN(500) // 5% base rate in BPS
      )
      .accounts({
        authority: owner.publicKey,
        pool: poolStatePDA,
        mxeAccount,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc({ commitment: "confirmed" });

    const pool = await (program.account as any).poolState.fetch(poolStatePDA);
    expect(pool.ltvWarningThreshold).to.equal(75);
    expect(pool.ltvCriticalThreshold).to.equal(85);
    expect(pool.liquidationBonus).to.equal(5);
    expect(pool.isPaused).to.be.false;
    console.log("  ✓ Pool initialized");
  });

  // ───────────────────────────────────────────────────────────────────────────
  // PHASE 2: Deposit Collateral
  // ───────────────────────────────────────────────────────────────────────────

  it("User deposits collateral (creates UserPosition)", async () => {
    const depositAmount = new BN(1_000 * 1e6); // 1,000 USDC
    const commitment = randomBytes(32);

    await program.methods
      .depositCollateral(depositAmount, Array.from(commitment))
      .accounts({
        depositor: user.publicKey,
        pool: poolStatePDA,
        position: positionPDA,
        collateralMint,
        userTokenAccount,
        poolVault,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([user])
      .rpc({ commitment: "confirmed" });

    const position = await (program.account as any).userPosition.fetch(positionPDA);
    expect(position.collateralAmount.toString()).to.equal(depositAmount.toString());
    expect(position.owner.toString()).to.equal(user.publicKey.toString());
    console.log("  ✓ Collateral deposited:", depositAmount.toNumber() / 1e6, "USDC");
  });

  // ───────────────────────────────────────────────────────────────────────────
  // PHASE 3: LTV Check → Borrow (MXE computation)
  // ───────────────────────────────────────────────────────────────────────────

  it("Queues LTV check for a borrow request and awaits MXE callback", async () => {
    const borrowAmount = new BN(500 * 1e6); // 500 USDC (50% LTV → Safe)

    // Encrypt the LTV inputs for the MXE
    // LtvInputs: {collateral_usd, debt_usd, ltv_warning, ltv_critical}
    const collateralUsd = BigInt(1_000 * 1e6); // 1000 USD
    const debtUsd       = BigInt(500 * 1e6);   // 500 USD → 50% LTV
    const { ciphertexts, pubKey, nonce } = await encryptInputs([
      collateralUsd,
      debtUsd,
      BigInt(75),   // LTV warning threshold
      BigInt(85),   // LTV critical threshold
    ]);

    const computationOffset = new BN(randomBytes(8).readBigUInt64LE().toString());
    const [pendingBorrowPDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("pending_borrow"), user.publicKey.toBuffer()],
      program.programId
    );

    const clusterAccount = getClusterAccAddress(arciumEnv.arciumClusterOffset);
    const mxeAccount = getMXEAccAddress(program.programId);
    const compDefAccount = getCompDefAccAddress(
      program.programId,
      Buffer.from(getCompDefAccOffset("check_ltv")).readUInt32LE()
    );

    console.log("  → Queuing LTV check computation...");
    const queueSig = await program.methods
      .queueCheckLtv(
        computationOffset,
        Array.from(ciphertexts[0]),
        Array.from(ciphertexts[1]),
        Array.from(ciphertexts[2]),
        Array.from(ciphertexts[3]),
        Array.from(pubKey),
        nonce,
        borrowAmount
      )
      .accountsPartial({
        computationAccount: getComputationAccAddress(arciumEnv.arciumClusterOffset, computationOffset),
        clusterAccount,
        mxeAccount,
        mempoolAccount: getMempoolAccAddress(arciumEnv.arciumClusterOffset),
        executingPool: getExecutingPoolAccAddress(arciumEnv.arciumClusterOffset),
        compDefAccount,
        payer: owner.publicKey,
        borrower: user.publicKey,
        pool: poolStatePDA,
        position: positionPDA,
        poolVault,
        userTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
        pendingBorrow: pendingBorrowPDA,
      })
      .signers([owner, user])
      .rpc({ commitment: "confirmed" });

    console.log("  → Queue sig:", queueSig);
    console.log("  → Awaiting MXE computation finalization (may take 10–30s)...");

    const finalizeSig = await awaitComputationFinalization(
      provider,
      computationOffset,
      program.programId,
      "confirmed"
    );

    console.log("  → Finalized sig:", finalizeSig);

    // After callback, check the position has been updated
    const position = await (program.account as any).userPosition.fetch(positionPDA);
    expect(position.debtAmount.toString()).to.equal(borrowAmount.toString());
    console.log("  ✓ Borrow executed via MXE LTV check:", borrowAmount.toNumber() / 1e6, "USDC");
  });

  // ───────────────────────────────────────────────────────────────────────────
  // PHASE 4: Health Factor Check (MXE computation)
  // ───────────────────────────────────────────────────────────────────────────

  it("Queues health factor check and receives tier in callback", async () => {
    // queue_health_check reuses check_ltv with LtvInputs (collateral, debt, 67, 91 for HF tiers)
    const ltvInputValues = [
      BigInt(1_000 * 1e6), // collateral_usd
      BigInt(500 * 1e6),  // debt_usd
      BigInt(67),         // ltv_warning (HF ~1.5x)
      BigInt(91),         // ltv_critical (HF ~1.1x)
    ];

    const { ciphertexts, pubKey, nonce } = await encryptInputs(ltvInputValues);
    const computationOffset = new BN(randomBytes(8).readBigUInt64LE().toString());

    const mxeAccount = getMXEAccAddress(program.programId);
    const compDefAccount = getCompDefAccAddress(
      program.programId,
      Buffer.from(getCompDefAccOffset("check_ltv")).readUInt32LE()
    );

    // Subscribe to health update event before queuing
    const healthEventPromise = new Promise<number>((resolve) => {
      const listener = program.addEventListener(
        "healthStatusUpdatedEvent",
        (event: any) => {
          if (event.user.toString() === user.publicKey.toString()) {
            program.removeEventListener(listener);
            resolve(event.healthTier);
          }
        }
      );
    });

    const [healthCheckStatePDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("health_check"), user.publicKey.toBuffer()],
      program.programId
    );

    console.log("  → Queuing health factor check (reuses check_ltv)...");
    await program.methods
      .queueHealthCheck(
        computationOffset,
        Array.from(ciphertexts[0]),
        Array.from(ciphertexts[1]),
        Array.from(ciphertexts[2]),
        Array.from(ciphertexts[3]),
        Array.from(pubKey),
        nonce
      )
      .accountsPartial({
        computationAccount: getComputationAccAddress(arciumEnv.arciumClusterOffset, computationOffset),
        clusterAccount: getClusterAccAddress(arciumEnv.arciumClusterOffset),
        mxeAccount,
        mempoolAccount: getMempoolAccAddress(arciumEnv.arciumClusterOffset),
        executingPool: getExecutingPoolAccAddress(arciumEnv.arciumClusterOffset),
        compDefAccount,
        payer: user.publicKey,
        pool: poolStatePDA,
        position: positionPDA,
        poolVault: poolVault,
        userTokenAccount: userTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
        healthCheckState: healthCheckStatePDA,
      })
      .signers([user])
      .rpc({ commitment: "confirmed" });

    console.log("  → Awaiting health factor MXE callback...");
    await awaitComputationFinalization(provider, computationOffset, program.programId, "confirmed");

    const healthTier = await healthEventPromise;
    // With 50% LTV (collateral 1000, debt 500, liq_threshold 80%), HF = 1.6 → Healthy
    expect(healthTier).to.equal(0); // 0 = Healthy

    const position = await (program.account as any).userPosition.fetch(positionPDA);
    expect(position.lastHealthTier).to.equal(0);
    console.log("  ✓ Health tier confirmed:", healthTier, "(Healthy)");
  });

  // ───────────────────────────────────────────────────────────────────────────
  // PHASE 5: Repayment
  // ───────────────────────────────────────────────────────────────────────────

  it("User repays debt", async () => {
    const repayAmount = new BN(500 * 1e6);

    await program.methods
      .repay(repayAmount)
      .accounts({
        repayer: user.publicKey,
        position: positionPDA,
        pool: poolStatePDA,
        userTokenAccount,
        poolVault,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      })
      .signers([user])
      .rpc({ commitment: "confirmed" });

    const position = await (program.account as any).userPosition.fetch(positionPDA);
    expect(position.debtAmount.toNumber()).to.equal(0);
    console.log("  ✓ Full repayment completed");
  });

  // ───────────────────────────────────────────────────────────────────────────
  // PHASE 6: Withdraw Collateral
  // ───────────────────────────────────────────────────────────────────────────

  it("User withdraws collateral after full repayment", async () => {
    const withdrawAmount = new BN(1_000 * 1e6);

    await program.methods
      .withdrawCollateral(withdrawAmount)
      .accounts({
        withdrawer: user.publicKey,
        position: positionPDA,
        pool: poolStatePDA,
        userTokenAccount,
        poolVault,
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID,
      })
      .signers([user])
      .rpc({ commitment: "confirmed" });

    const position = await (program.account as any).userPosition.fetch(positionPDA);
    expect(position.collateralAmount.toNumber()).to.equal(0);
    console.log("  ✓ Collateral withdrawn");
  });

  // ───────────────────────────────────────────────────────────────────────────
  // PHASE 7: Credit Score (MXE)
  // ───────────────────────────────────────────────────────────────────────────

  it("Computes private credit score and updates tier", async () => {
    // CreditInputs: repayment_count, late_count, liquidation_count,
    //               collateral_diversity, position_age_days,
    //               wallet_age_days, tx_volume_usd_k
    const creditValues = [
      BigInt(10),  // repayment_count: 10 on-time repayments
      BigInt(0),   // late_repayment_count: 0
      BigInt(0),   // liquidation_count: 0
      BigInt(2),   // collateral_diversity: 2 asset types
      BigInt(90),  // position_age_days: 90 days
      BigInt(365), // wallet_age_days: 1 year
      BigInt(50),  // tx_volume_usd_k: $50k
    ];

    const { ciphertext, pubKey, nonce } = await encryptInputs(creditValues);
    const computationOffset = new BN(randomBytes(8).readBigUInt64LE().toString());

    const mxeAccount = getMXEAccAddress(program.programId);
    const compDefAccount = getCompDefAccAddress(
      program.programId,
      Buffer.from(getCompDefAccOffset("compute_credit_score")).readUInt32LE()
    );

    const creditEventPromise = new Promise<number>((resolve) => {
      const listener = program.addEventListener(
        "creditTierUpdatedEvent",
        (event: any) => {
          if (event.user.toString() === user.publicKey.toString()) {
            program.removeEventListener(listener);
            resolve(event.newTier);
          }
        }
      );
    });

    await program.methods
      .queueComputeCreditScore(
        computationOffset,
        Array.from(ciphertext),
        Array.from(pubKey),
        nonce
      )
      .accountsPartial({
        computationAccount: getComputationAccAddress(arciumEnv.arciumClusterOffset, computationOffset),
        clusterAccount: getClusterAccAddress(arciumEnv.arciumClusterOffset),
        mxeAccount,
        mempoolAccount: getMempoolAccAddress(arciumEnv.arciumClusterOffset),
        executingPool: getExecutingPoolAccAddress(arciumEnv.arciumClusterOffset),
        compDefAccount,
        payer: user.publicKey,
        position: positionPDA,
      })
      .signers([user])
      .rpc({ commitment: "confirmed" });

    await awaitComputationFinalization(provider, computationOffset, program.programId, "confirmed");

    const newTier = await creditEventPromise;
    // With the input signals above, score should be high (Gold or Platinum tier)
    expect(newTier).to.be.lessThanOrEqual(2); // 0=Platinum, 1=Gold, 2=Silver
    console.log("  ✓ Credit tier updated to:", ["Platinum", "Gold", "Silver", "Bronze", "Unrated"][newTier]);
  });
});
