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
import { FeeWallet } from "../src/services/FeeWallet.js"
import { RegisteredFPC } from "../../../aztec-contracts/dist/services/FPCService.js"
import { FPCPaymentType } from "@obsidion/sdk"
import { AztecAddress } from "@aztec/aztec.js/addresses"

const DEFAULT_FEE_JUICE_AMOUNT = 1000000000000000000000n
const USDC_TOKEN_ADDRESS = AztecAddress.fromString("0x1234567890123456789012345678901234567890")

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

  // 2. Get services from FeeWallet
  const fpcService = feeWallet.getFPCService()
  const bridgingService = feeWallet.getBridgingService()
  const feeAccount = await feeWallet.getAccount()
  if (!feeAccount) {
    throw new Error("Fee account not found")
  }

  const testAccount = feeWallet.getTestAccount()
  if (!testAccount) {
    throw new Error("Test account not found")
  }

  // 4. Bridge fee juice to the new account
  console.log("💰 Bridging fee juice to Sponsored FPC...")
  const bridgeResult = await bridgingService.bridge(
    {
      amount: DEFAULT_FEE_JUICE_AMOUNT,
      recipient: feeAccount.address,
      mint: true,
    },
    testAccount.getAddress(),
  )

  await bridgingService.claim(bridgeResult, feeAccount.address, testAccount.getAddress())

  const balance = await bridgingService.getL2Balance(feeAccount.address, feeAccount.address)
  console.log("balance", balance.toString())

  // Use testAccount to pay for deployment (it has sandbox fee juice)
  const fpcInstance = (await fpcService.deployFPC(
    USDC_TOKEN_ADDRESS,
    testAccount.getAddress(),
    FPCPaymentType.USDC,
    {
      from: testAccount.getAddress(),
    },
  )) as RegisteredFPC

  // now we bridge for the FPC
  const bridgeResult2 = await bridgingService.bridge(
    {
      amount: DEFAULT_FEE_JUICE_AMOUNT,
      recipient: fpcInstance.address,
      mint: true,
    },
    testAccount.getAddress(),
  )
  await bridgingService.claim(bridgeResult2, fpcInstance.address, testAccount.getAddress())

  //check the balance of the FPC
  const balanceFPC = await bridgingService.getL2Balance(
    fpcInstance.address,
    testAccount.getAddress(),
  )
  console.log("balanceFPC", balanceFPC.toString())

  process.exit(0)
}

main().catch((error) => {
  console.error("❌ Error deploying Sponsored FPC:", error)
  process.exit(1)
})
