#!/usr/bin/env npx ts-node
/**
 * Upload build/*.arcis circuits to IPFS for offchain deployment.
 * Uses Pinata SDK pinFromFS to upload as a directory (single CID).
 *
 * Auth (use one):
 *   A) PINATA_JWT=...                    (recommended – one token, no Key/Secret mix-up)
 *   B) PINATA_API_KEY=... PINATA_SECRET_KEY=...
 *
 * Get JWT: Pinata dashboard → API Keys → New Key → enable "pinFileToIPFS"
 *
 * Usage:
 *   PINATA_JWT=... yarn upload-circuits
 *   # Then use the printed CIRCUIT_BASE_URL when building and deploying
 */

import * as fs from "fs";
import * as path from "path";
import * as os from "os";
const Pinata = require("@pinata/sdk");

const BUILD_DIR = path.join(__dirname, "../build");
const CIRCUITS = ["check_ltv", "authorize_liquidation", "compute_credit_score", "check_health_factor"];

async function main() {
  const jwt = process.env.PINATA_JWT;
  const apiKey = process.env.PINATA_API_KEY;
  const secret = process.env.PINATA_SECRET_KEY;

  let pinata: any;
  if (jwt) {
    pinata = new Pinata({ pinataJWTKey: jwt });
  } else if (apiKey && secret) {
    pinata = new Pinata({ pinataApiKey: apiKey, pinataSecretApiKey: secret });
  } else {
    console.error("Set PINATA_JWT (recommended) or PINATA_API_KEY + PINATA_SECRET_KEY");
    console.error("JWT: Pinata → API Keys → New Key → enable pinFileToIPFS");
    process.exit(1);
  }

  const tmpDir = path.join(os.tmpdir(), `arcium-circuits-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  try {
    for (const name of CIRCUITS) {
      const src = path.join(BUILD_DIR, `${name}.arcis`);
      if (!fs.existsSync(src)) {
        console.log(`  ↳ ${name}: skip (no build/${name}.arcis)`);
        continue;
      }
      fs.copyFileSync(src, path.join(tmpDir, `${name}.arcis`));
      console.log(`  ✓ ${name}: added`);
    }

    const result = await pinata.pinFromFS(tmpDir);
    const base = `https://gateway.pinata.cloud/ipfs/${result.IpfsHash}`;

    console.log("\n═══════════════════════════════════════════════════");
    console.log(" Set for offchain redeploy (~3–4 SOL instead of ~30):");
    console.log(`   export CIRCUIT_BASE_URL="${base}"`);
    console.log("\n Then:");
    console.log(`   CIRCUIT_BASE_URL="${base}" arcium build`);
    console.log("   arcium deploy --cluster-offset 456 --recovery-set-size 4 --keypair-path ~/.config/solana/id.json --rpc-url <RPC>");
    console.log(`   CIRCUIT_BASE_URL="${base}" anchor run deploy`);
    console.log("═══════════════════════════════════════════════════\n");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err: any) => {
  const msg = err?.response?.data ?? err?.message ?? err;
  console.error("Upload failed:", typeof msg === "object" ? JSON.stringify(msg) : msg);
  process.exit(1);
});
