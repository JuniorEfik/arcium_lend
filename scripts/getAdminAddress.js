const { ethers } = require('hardhat')

async function main() {
  const [signer] = await ethers.getSigners()
  console.log('Admin Address:', signer.address)
}

main().catch(err => { console.error(err); process.exit(1) })
