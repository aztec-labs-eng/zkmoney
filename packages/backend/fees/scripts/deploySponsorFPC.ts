/**
 * Script to deploy the Sponsored FPC contract and bridge fee juice to it
 *
 * Usage:
 *   pnpm deploy:sponsor-fpc --amount 1000000000000000000000
 *
 * This script mirrors the sponsor_fpc.test.ts pattern using
 * FPCService and FeeJuiceBridgingService.
 */

// USE_LOCAL_ARTIFACT=true npx tsx deploySponsorFPC.ts

import "dotenv/config"
import { parseArgs } from "node:util"
import { getSponsoredFPCInstance } from "@obsidion/sdk"
import { FeeWallet } from "../src/wallet/FeeWallet.js"
import { RegisteredFPC } from "../../../aztec-contracts/dist/services/FPCService.js"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"

const DEFAULT_FEE_JUICE_AMOUNT = 1000000000000000000000n

async function main() {
  // Parse command line arguments
  const { values } = parseArgs({
    options: {
      amount: {
        type: "string",
        short: "a",
      },
    },
  })

  // const feeJuiceAmount = values.amount || DEFAULT_FEE_JUICE_AMOUNT

  // 1. Initialize FeeWallet
  const feeWallet = FeeWallet.getInstance()
  await feeWallet.initialize()

  // 2. Get services from FeeWallet
  const fpcService = feeWallet.getFPCService()
  const bridgingService = feeWallet.getBridgingService()
  const feeAccount = feeWallet.getDeployerAccount()
  if (!feeAccount) {
    throw new Error("Fee account not found")
  }

  // register the sponsored FPC contract (Sandbox)
  const sponsoredFPCInstance = await getSponsoredFPCInstance()
  await feeWallet.getWallet().pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })

  // 4. Bridge fee juice to the new account
  console.log("💰 Bridging fee juice to Sponsored FPC...")
  const bridgeResult = await bridgingService.bridgeAndClaim(
    DEFAULT_FEE_JUICE_AMOUNT,
    feeAccount.getAddress(),
    feeAccount.getAddress(),
    true,
    120,
    feeAccount,
  )

  console.log("balance", bridgeResult.toString())

  // Use testAccount to pay for deployment (it has sandbox fee juice)
  const sponsorFpcInstance = (await fpcService.deploySponsoredFPC(
    feeAccount.getAddress(),
  )) as RegisteredFPC

  // now we bridge for the FPC
  const bridgeResult2 = await bridgingService.bridge(
    DEFAULT_FEE_JUICE_AMOUNT,
    sponsorFpcInstance.address,
    true,
    120,
    feeAccount,
  )
  //claim on behalf of the fee account
  await bridgingService.claim(bridgeResult2, sponsorFpcInstance.address, feeAccount.getAddress())

  //check the balance of the FPC
  const balanceFPC = await bridgingService.getL2Balance(
    sponsorFpcInstance.address,
    feeAccount.getAddress(),
  )
  console.log("balanceFPC", balanceFPC.toString())

  process.exit(0)
}

main().catch((error) => {
  console.error("❌ Error deploying Sponsored FPC:", error)
  process.exit(1)
})
