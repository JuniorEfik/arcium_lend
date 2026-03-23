# ArciumLend

Confidential lending and borrowing on Solana. Collateral, debt, and health factors are computed inside Arcium MXE — values stay encrypted on-chain.

## Prerequisites

- **Rust** — [rustup.rs](https://rustup.rs/)
- **Solana CLI 2.3+** — `sh -c "$(curl -sSfL https://release.solana.com/stable/install)"`
- **Anchor 0.32** — `cargo install --git https://github.com/coral-xyz/anchor avm && avm install 0.32.1`
- **Arcium CLI** — `curl --proto '=https' --tlsv1.2 -sSfL https://install.arcium.com/ | bash`
- **Node.js 20+**, **Yarn**, **npm**

## Setup

### 1. Clone and install

```bash
git clone <repo-url>
cd arcium
yarn install
cd frontend && npm install && cd ..
```

### 2. Install Arcium tooling

```bash
arcup install
```

### 3. Build program and circuits

```bash
arcium build
```

This compiles the Anchor program and Arcium circuits.

### 4. Deploy to devnet

```bash
solana config set --url devnet
solana airdrop 4
arcium build
anchor migrate
```

The deploy script writes the program ID to `frontend/lib/idl.json`. Copy `frontend/.env.example` to `frontend/.env.local` and set:

```bash
cp frontend/.env.example frontend/.env.local
```

Edit `frontend/.env.local`:

| Variable | Description |
|----------|-------------|
| `NEXT_PUBLIC_LENDING_POOL_PROGRAM_ID` | From `target/idl/lending_pool.json` → `address` (or `Anchor.toml` after deploy) |
| `NEXT_PUBLIC_SOLANA_CLUSTER` | `devnet` or `mainnet-beta` |
| `NEXT_PUBLIC_RPC_ENDPOINT` | Solana RPC URL (Helius, Alchemy, etc.) |
| `NEXT_PUBLIC_ARCIUM_CLUSTER_OFFSET` | Default `456`; must match `Arcium.toml` if you use a custom cluster |

### 5. Run the frontend

```bash
cd frontend
npm run dev
```

Open `http://localhost:3000`, connect a wallet (Phantom, Solflare), and deposit USDC on devnet.

## Running tests

```bash
# Terminal 1: start Arcium localnet
arcium localnet

# Terminal 2: run tests
arcium test
```

## Project layout

```
arcium/
├── programs/lending_pool/   # Anchor program (Rust)
├── encrypted-ixs/            # Arcium circuits (Arcis)
├── skills/                   # OpenClaw agent definitions
├── migrations/deploy.ts     # On-chain init + IDL copy
└── frontend/                 # Next.js app
```

## Architecture

- **Lending pool program** — Deposit, borrow, repay, withdraw. LTV checks and liquidations are gated by Arcium MXE callbacks.
- **MPC circuits** — `check_ltv`, `authorize_liquidation`, `compute_credit_score`. Values stay encrypted; only tier/authorization flags are revealed.
- **OpenClaw skills** — `monitor.skill.md`, `execution.skill.md`, `credit_oracle.skill.md` define agent behavior for health monitoring and auto-repay.

## License

MIT
