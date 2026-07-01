// Test for FeeJuiceBridgeHandler - demonstrates bridging fee juice from L1 to L2

import { beforeAll, it, describe, expect } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { FPCPaymentType } from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FunctionSelector } from "@aztec/stdlib/abi"
import type { FPCDeployer, RegisteredFPC } from "../../src/FPCDeployer.js"
import type { FeeJuiceBridgeHandler } from "../../src/FeeJuiceBridgeHandler.js"
import { deployTestToken } from "../../../../sdk/test/utils/helper.js"
import type { ObsidionWalletTest } from "@obsidion/sdk/test"
import { setupFeesTestHarnessWithBridge } from "../utils.js"
import { PasswordFPCPaymentMethod } from "@obsidion/sdk"

import dotenv from "dotenv"
import { GasSettings } from "@aztec/stdlib/gas"
dotenv.config()

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e18 - sandbox has limited fee juice
const PASSWORD = "password"
const INCORRECT_PASSWORD = "incorrect"

describe("FeeJuiceBridgeHandler", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let bridgeHandler: FeeJuiceBridgeHandler
  let fpcDeployer: FPCDeployer
  let sponsoredFeePaymentMethod: FeePaymentMethod
  let passwordFPC: RegisteredFPC
  let gasSettings: GasSettings

  beforeAll(async () => {
    const harness = await setupFeesTestHarnessWithBridge()
    wallet = harness.wallet
    deployerAccount = harness.deployerAccount
    recipientAccount = harness.recipientAccount
    fpcDeployer = harness.fpcDeployer
    bridgeHandler = harness.bridgeHandler
    sponsoredFeePaymentMethod = harness.sponsoredFeePaymentMethod
    gasSettings = GasSettings.fallback({
      maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
    })
  })

  it("encodes the password as a Noir str<31> argument", async () => {
    const paymentContract = AztecAddress.fromBigIntUnsafe(123n)
    const paymentMethod = new PasswordFPCPaymentMethod(
      "password",
      paymentContract,
      GasSettings.empty(),
    )

    const payload = await paymentMethod.getExecutionPayload()
    const call = payload.calls[0]

    expect(call.to.equals(paymentContract)).toBe(true)
    expect(call.args).toHaveLength(33)
    expect(call.args[2].toBigInt()).toBe(BigInt("p".charCodeAt(0)))
    expect(call.args[3].toBigInt()).toBe(BigInt("a".charCodeAt(0)))
    expect(call.args[9].toBigInt()).toBe(BigInt("d".charCodeAt(0)))
    expect(call.args[10].toBigInt()).toBe(0n)
    expect(call.args[32].toBigInt()).toBe(0n)

    const expectedSelector = await FunctionSelector.fromSignature(
      "fee_entrypoint_private(u128,Field,str<31>)",
    )
    expect(call.selector.equals(expectedSelector)).toBe(true)
  })

  it("should deploy a Password FPC", async () => {
    passwordFPC = await fpcDeployer.deployPasswordFPC(deployerAccount.getAddress(), PASSWORD, {
      from: deployerAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })
    expect(passwordFPC).toBeDefined()
    expect(passwordFPC.paymentType).toBe(FPCPaymentType.PASSWORD_FPC)
  })

  it("bridge and claim feejuice to the fpc", async () => {
    const balanceBefore = await bridgeHandler.getL2Balance(
      passwordFPC.address,
      deployerAccount.getAddress(),
    )

    const finalBalance = await bridgeHandler.bridgeAndClaim(
      FEE_JUICE_AMOUNT,
      passwordFPC.address,
      deployerAccount.getAddress(),
      true,
      undefined,
      deployerAccount,
    )
    expect(finalBalance).toBeGreaterThan(balanceBefore)
    expect(finalBalance).toBeGreaterThanOrEqual(FEE_JUICE_AMOUNT)
  })

  it("should be used to deploy token to L2", async () => {
    const sendOptions = {
      from: deployerAccount.getAddress(),
      fee: {
        paymentMethod: new PasswordFPCPaymentMethod(PASSWORD, passwordFPC.address, gasSettings),
      },
    }
    const token = await deployTestToken(
      //@ts-ignore
      wallet,
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      0n,
      undefined,
      "Test Token",
      "TT",
      18n,
      sendOptions,
    )
    expect(token).toBeDefined()
    console.log("Token deployed:", token.contract.address.toString())
  })

  it("fails with incorrect password", async () => {
    const sendOptions = {
      from: deployerAccount.getAddress(),
      fee: {
        paymentMethod: new PasswordFPCPaymentMethod(
          INCORRECT_PASSWORD,
          passwordFPC.address,
          gasSettings,
        ),
      },
    }
    await expect(
      deployTestToken(
        //@ts-ignore
        wallet,
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
        0n,
        undefined,
        "Test Token",
        "TT",
        18n,
        sendOptions,
      ),
      // Bare toThrow(): a failing FPC fee-path private assert does not reliably surface the Noir
      // assert string (the sibling ObsidionFPC integration tests match nothing here either). Tighten
      // to /invalid password/ only after capturing the actual surfaced error from a live sandbox run.
    ).rejects.toThrow()
  })
})
