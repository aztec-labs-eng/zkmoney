/**
 * Script to deploy the Sponsored FPC contract and bridge fee juice to it
 *
 * Usage:
 *   pnpm deploy:sponsor-fpc --amount 1000000000000000000000
 *
 * This script mirrors the sponsor_fpc.test.ts pattern using
 * FPCService and FeeJuiceBridgingService.
 */

import { parseArgs } from "node:util"
import { getSponsoredFPCInstance } from "@obsidion/sdk"
import { FeeWallet } from "../src/wallet/FeeWallet.js"
import { RegisteredFPC } from "../../../aztec-contracts/dist/services/FPCService.js"
import { FPCPaymentType } from "@obsidion/sdk"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"

const DEFAULT_FEE_JUICE_AMOUNT = 1000000000000000000000n
const USDC_TOKEN_ADDRESS = AztecAddress.fromString(
  "0x12b4a5dee6fb74a123282bd396634ef352fea2e970eb82ad2067089061b3a999",
)

// just an example of a deploying a FPC for USDC, ideally we would have
// a pre funded address with fee juiceto deploy the FPC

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

  // register the sponsored FPC contract (Sandbox)
  const sponsoredFPCInstance = await getSponsoredFPCInstance()
  await feeWallet.getWallet().pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })

  // 2. Get services from FeeWallet
  const fpcService = feeWallet.getFPCService()
  const bridgingService = feeWallet.getBridgingService()
  const feeAccount = feeWallet.getDeployerAccount()
  if (!feeAccount) {
    throw new Error("Fee account not found")
  }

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
  const fpcInstance = (await fpcService.deployFPC(
    USDC_TOKEN_ADDRESS,
    feeAccount.getAddress(),
    FPCPaymentType.USDC,
    {
      from: feeAccount.getAddress(),
    },
  )) as RegisteredFPC

  // now we bridge for the FPC
  const bridgeResult2 = await bridgingService.bridge(
    DEFAULT_FEE_JUICE_AMOUNT,
    fpcInstance.address,
    true,
    120,
    feeAccount,
  )

  //claim on behalf of the fee account
  await bridgingService.claim(bridgeResult2, fpcInstance.address, feeAccount.getAddress())

  //check the balance of the FPC
  const balanceFPC = await bridgingService.getL2Balance(
    fpcInstance.address,
    feeAccount.getAddress(),
  )
  console.log("balanceFPC", balanceFPC.toString())

  process.exit(0)
}

main().catch((error) => {
  console.error("❌ Error deploying Sponsored FPC:", error)
  process.exit(1)
})
