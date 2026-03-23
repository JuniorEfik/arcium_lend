/**
 * MXE Cluster Migration — Completes migration when MXE is stuck in "Migration" state
 *
 * Run when borrow fails with "MXE is in migration state, cannot queue new computations".
 *
 * Usage:
 *   yarn migrate-mxe
 *
 * Prerequisites:
 *   - MXE authority wallet (ANCHOR_WALLET / ~/.config/solana/id.json)
 *   - Sufficient SOL (~1+ SOL for migration txs)
 *   - RPC with good rate limits (set SOLANA_RPC_URL or use .env)
 */

import { Keypair } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { spawnSync, type SpawnSyncReturns } from "child_process";

const PROGRAM_ID = process.env.LENDING_POOL_PROGRAM_ID ?? "7zNrbDMS4MQY19CYnvkUiGv64PdHvXtpSMfQBAPRWBw8";
const TARGET_CLUSTER = 69420; // Less loaded than 456
const RPC = process.env.SOLANA_RPC_URL ?? process.env.ANCHOR_PROVIDER_URL ?? "https://devnet.helius-rpc.com/?api-key=3a322950-c215-452d-aec1-218610eba1c6";
const MAX_RETRIES = 3;

function loadWallet(p: string): Keypair {
  const resolved = path.resolve(p.replace("~", os.homedir()));
  return Keypair.fromSecretKey(
    new Uint8Array(JSON.parse(fs.readFileSync(resolved, "utf8")))
  );
}

function runMigrate(walletPath: string): SpawnSyncReturns<string | Buffer> {
  return spawnSync(
    "arcium",
    [
      "migrate-cluster", PROGRAM_ID,
      "--keypair-path", walletPath,
      "--cluster-offset", String(TARGET_CLUSTER),
      "--skip-recovery",
      "--rpc-url", RPC,
    ],
    {
      stdio: "pipe",
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    }
  );
}

async function main() {
  const walletPath = process.env.ANCHOR_WALLET ?? path.join(os.homedir(), ".config", "solana", "id.json");
  loadWallet(walletPath);

  console.log("\n═══════════════════════════════════════════════════");
  console.log(" MXE Cluster Migration");
  console.log(`  Program: ${PROGRAM_ID}`);
  console.log(`  Target cluster: ${TARGET_CLUSTER}`);
  console.log(`  RPC: ${RPC}`);
  console.log("═══════════════════════════════════════════════════\n");

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    console.log(`Attempt ${attempt}/${MAX_RETRIES}: Running arcium migrate-cluster...\n`);
    const result = runMigrate(walletPath);
    const output = String(result.stdout ?? "") + String(result.stderr ?? "");
    process.stdout.write(output);

    if (result.status === 0) {
      console.log("\n  ✓ Migration complete. Update ARCIUM_CLUSTER_OFFSET to", TARGET_CLUSTER);
      console.log("    In frontend/.env.local add: NEXT_PUBLIC_ARCIUM_CLUSTER_OFFSET=69420\n");
      return;
    }
    if (attempt < MAX_RETRIES) {
      console.log("\n  Waiting 60s before retry...\n");
      await new Promise((r) => setTimeout(r, 60_000));
    } else {
      console.log("\n  ⚠ Migration failed after", MAX_RETRIES, "attempts.");
      console.log("    Arcium Discord: discord.gg/arcium — ask for devnet migration support\n");
      process.exit(1);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
