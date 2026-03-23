#!/bin/bash
# Fresh deploy with new program ID. Use when cluster 456 MXE init fails with
# "account already in use" (existing program's MXE state conflicts).
#
# Usage: ./scripts/fresh-deploy.sh
# Then run the printed deploy command.

set -e
cd "$(dirname "$0")/.."

KEYPAIR="target/deploy/lending_pool-keypair.json"
mkdir -p target/deploy

echo "Generating new program keypair..."
solana-keygen new -o "$KEYPAIR" --force --no-bip39-passphrase

PUBKEY=$(solana-keygen pubkey "$KEYPAIR")
echo "New program ID: $PUBKEY"

echo "Updating declare_id in lib.rs..."
sed -i "s/declare_id!(\".*\")/declare_id!(\"$PUBKEY\")/" programs/lending_pool/src/lib.rs

echo "Updating Anchor.toml..."
sed -i "s/lending_pool = \".*\"/lending_pool = \"$PUBKEY\"/" Anchor.toml

echo "Updating Arcium.toml..."
sed -i "s/lending_pool = \".*\"/lending_pool = \"$PUBKEY\"/" Arcium.toml

echo ""
echo "Done. Next steps:"
echo "  1. CIRCUIT_BASE_URL=\"https://gateway.pinata.cloud/ipfs/QmUq3fbKsf2Wc2BC388P4WBxnbsc1jBPn8kCrV87CdiV2G\" arcium build"
echo "  2. arcium deploy --cluster-offset 456 --recovery-set-size 4 --keypair-path ~/.config/solana/id.json --rpc-url \"<YOUR_RPC>\""
echo "  3. CIRCUIT_BASE_URL=\"https://gateway.pinata.cloud/ipfs/QmUq3fbKsf2Wc2BC388P4WBxnbsc1jBPn8kCrV87CdiV2G\" anchor run deploy"
echo ""
echo "After deploy, update frontend/.env.local with NEXT_PUBLIC_LENDING_POOL_PROGRAM_ID=$PUBKEY"
