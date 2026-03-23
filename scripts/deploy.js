/**
 * PrivateLend Deployment Script
 *
 * Deployment order:
 *   1. MockArciumMXE (dev/testnet) or use real Arcium MXE address (mainnet)
 *   2. ArciumOracle
 *   3. InterestRateModel
 *   4. PrivateCollateralManager
 *   5. CreditRegistry
 *   6. PrivateLendingPool
 *   7. LiquidationEngine
 *   8. Wire up references
 *   9. Update frontend/.env.local
 */

const { ethers } = require('hardhat')
const fs = require('fs')
const path = require('path')

async function main() {
  const [deployer] = await ethers.getSigners()
  console.log('\n🔒 PrivateLend Deployment')
  console.log('='.repeat(50))
  console.log('Deployer:', deployer.address)
  console.log('Balance:', ethers.formatUnits(await ethers.provider.getBalance(deployer.address), 6), 'USDC')
  console.log('Network:', (await ethers.provider.getNetwork()).name)
  console.log('='.repeat(50))

  // ── 1. Deploy MockArciumMXE (replace with real MXE address on mainnet) ────
  console.log('\n[1/7] Deploying MockArciumMXE...')
  const MockMXE = await ethers.getContractFactory('MockArciumMXE')
  const mockMXE = await MockMXE.deploy()
  await mockMXE.waitForDeployment()
  const mxeAddress = await mockMXE.getAddress()
  console.log('  MockArciumMXE:', mxeAddress)

  // ── 2. ArciumOracle ────────────────────────────────────────────────────────
  console.log('\n[2/7] Deploying ArciumOracle...')
  const Oracle = await ethers.getContractFactory('ArciumOracle')
  const oracle = await Oracle.deploy(mxeAddress)
  await oracle.waitForDeployment()
  const oracleAddress = await oracle.getAddress()
  // Authorize deployer as price reporter for testing
  await oracle.authorizeReporter(deployer.address)
  console.log('  ArciumOracle:', oracleAddress)

  // ── 3. InterestRateModel ───────────────────────────────────────────────────
  console.log('\n[3/7] Deploying InterestRateModel...')
  const IRM = await ethers.getContractFactory('InterestRateModel')
  const irm = await IRM.deploy()
  await irm.waitForDeployment()
  const irmAddress = await irm.getAddress()
  console.log('  InterestRateModel:', irmAddress)

  // ── 4. PrivateCollateralManager ────────────────────────────────────────────
  console.log('\n[4/7] Deploying PrivateCollateralManager...')
  const ColMgr = await ethers.getContractFactory('PrivateCollateralManager')
  const colMgr = await ColMgr.deploy(mxeAddress, oracleAddress)
  await colMgr.waitForDeployment()
  const colMgrAddress = await colMgr.getAddress()
  console.log('  PrivateCollateralManager:', colMgrAddress)

  // ── 5. CreditRegistry ─────────────────────────────────────────────────────
  console.log('\n[5/7] Deploying CreditRegistry...')
  const CreditReg = await ethers.getContractFactory('CreditRegistry')
  const creditReg = await CreditReg.deploy(mxeAddress)
  await creditReg.waitForDeployment()
  const creditRegAddress = await creditReg.getAddress()
  // Authorize deployer as relay for testing
  await creditReg.authorizeRelay(deployer.address)
  console.log('  CreditRegistry:', creditRegAddress)

  // ── 6. PrivateLendingPool ──────────────────────────────────────────────────
  console.log('\n[6/7] Deploying PrivateLendingPool...')
  const LendPool = await ethers.getContractFactory('PrivateLendingPool')
  const lendPool = await LendPool.deploy(
    mxeAddress,
    irmAddress,
    colMgrAddress,
    creditRegAddress,
  )
  await lendPool.waitForDeployment()
  const lendPoolAddress = await lendPool.getAddress()
  console.log('  PrivateLendingPool:', lendPoolAddress)

  // ── 7. LiquidationEngine ──────────────────────────────────────────────────
  console.log('\n[7/7] Deploying LiquidationEngine...')
  const LiqEngine = await ethers.getContractFactory('LiquidationEngine')
  const liqEngine = await LiqEngine.deploy(mxeAddress, lendPoolAddress, colMgrAddress)
  await liqEngine.waitForDeployment()
  const liqEngineAddress = await liqEngine.getAddress()
  // Authorize deployer as keeper for testing
  await liqEngine.authorizeKeeper(deployer.address)
  console.log('  LiquidationEngine:', liqEngineAddress)

  // ── Configure USDC market on Arc Network ──────────────────────────────────
  const USDC_ADDRESS = '0x3600000000000000000000000000000000000000'
  const EURC_ADDRESS = '0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a'

  console.log('\n[+] Adding USDC market to lending pool...')
  try {
    await lendPool.addMarket(USDC_ADDRESS, 1000) // 10% reserve factor
    console.log('  USDC market added.')
  } catch (e) { console.warn('  USDC market may already exist:', e.message) }

  console.log('[+] Adding EURC market to lending pool...')
  try {
    await lendPool.addMarket(EURC_ADDRESS, 1000)
    console.log('  EURC market added.')
  } catch (e) { console.warn('  EURC market may already exist:', e.message) }

  console.log('[+] Configuring USDC as collateral...')
  try {
    await colMgr.configureCollateral(USDC_ADDRESS, 7500, 8500, 6)
    console.log('  USDC collateral configured (LTV 75%, Liq 85%).')
  } catch (e) { console.warn('  USDC collateral config error:', e.message) }

  console.log('[+] Configuring EURC as collateral...')
  try {
    await colMgr.configureCollateral(EURC_ADDRESS, 7500, 8500, 6)
    console.log('  EURC collateral configured.')
  } catch (e) { console.warn('  EURC collateral config error:', e.message) }

  // ── Summary ───────────────────────────────────────────────────────────────
  const addresses = {
    arciumMXE: mxeAddress,
    arciumOracle: oracleAddress,
    interestRateModel: irmAddress,
    privateCollateralManager: colMgrAddress,
    creditRegistry: creditRegAddress,
    privateLendingPool: lendPoolAddress,
    liquidationEngine: liqEngineAddress,
  }

  console.log('\n' + '='.repeat(50))
  console.log('DEPLOYMENT COMPLETE')
  console.log('='.repeat(50))
  Object.entries(addresses).forEach(([k, v]) => console.log(`  ${k}: ${v}`))

  // ── Write frontend .env.local ─────────────────────────────────────────────
  const envContent = `# PrivateLend Contract Addresses — generated by deploy.js
NEXT_PUBLIC_ADMIN_ADDRESS=${deployer.address}
NEXT_PUBLIC_ARCIUM_MXE_ADDRESS=${mxeAddress}
NEXT_PUBLIC_ARCIUM_ORACLE_ADDRESS=${oracleAddress}
NEXT_PUBLIC_INTEREST_RATE_MODEL_ADDRESS=${irmAddress}
NEXT_PUBLIC_COLLATERAL_MANAGER_ADDRESS=${colMgrAddress}
NEXT_PUBLIC_CREDIT_REGISTRY_ADDRESS=${creditRegAddress}
NEXT_PUBLIC_LENDING_POOL_ADDRESS=${lendPoolAddress}
NEXT_PUBLIC_LIQUIDATION_ENGINE_ADDRESS=${liqEngineAddress}
`
  const envPath = path.join(__dirname, '../frontend/.env.local')
  fs.writeFileSync(envPath, envContent)
  console.log(`\n✅ frontend/.env.local written to: ${envPath}`)
  console.log('\nRun the UI:')
  console.log('  cd frontend && npm install && npm run dev')
}

main().catch(err => { console.error(err); process.exit(1) })
