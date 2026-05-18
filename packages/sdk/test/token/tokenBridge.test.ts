import { beforeAll, describe, expect, it } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { TokenService } from "../../src/index.js"
import { TokenBridgeService } from "../../src/services/TokenBridgeService.js"
import { setupAssertedTokenSandbox } from "../utils/assertedTokenOxideSandbox.js"

describe("TokenBridgeService — exitToL1Private", () => {
  let tokenService: TokenService
  let bridgeService: TokenBridgeService
  let deployerAccount: BaseAccount
  let resolveSpendMetadata: SpendMetadataResolver

  beforeAll(async () => {
    const sandbox = await setupAssertedTokenSandbox({ initialFundHuman: "500" })
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    deployerAccount = sandbox.accounts[0]!

    bridgeService = await TokenBridgeService.create(
      sandbox.wallet,
      deployerAccount,
      tokenService,
      undefined,
      sandbox.teeSigner,
    )
    bridgeService.setTeeSigner(sandbox.teeSigner)
  })

  it("should exit tokens to L1 and reduce private balance", async () => {
    const exitRawAmount = 100_000_000n // 0.1 DAI in raw (9 decimals)

    const balanceBefore = await tokenService.getBalance(deployerAccount)
    expect(balanceBefore).toBeGreaterThanOrEqual(exitRawAmount)

    const result = await bridgeService.exitToL1Private(
      EthAddress.ZERO,
      exitRawAmount.toString(),
      {
        userAccount: deployerAccount,
        useRawAmount: true,
        resolveSpendMetadata,
      },
    )
    const settled = await result.txPromise

    expect(result.txHash).toBeDefined()
    expect(typeof settled.blockNumber).toBe("number")
    expect(settled.blockNumber).toBeGreaterThan(0)

    expect(typeof settled.amount).toBe("bigint")
    expect(settled.amount).toBe(exitRawAmount)
    expect(typeof settled.humanReadableAmount).toBe("string")
    expect(settled.humanReadableAmount.length).toBeGreaterThan(0)
    expect(typeof settled.l1Recipient).toBe("string")
    expect(settled.l1Recipient.toLowerCase()).toBe(EthAddress.ZERO.toString().toLowerCase())
    expect(typeof settled.txHash).toBe("string")
    expect(settled.txHash).toMatch(/^0x[0-9a-fA-F]+$/)

    const balanceAfter = await tokenService.getBalance(deployerAccount)
    expect(balanceBefore - balanceAfter).toBe(exitRawAmount)
  })

  it("should exit full balance to L1", async () => {
    const balanceBefore = await tokenService.getBalance(deployerAccount)
    expect(balanceBefore).toBeGreaterThan(0n)

    const result = await bridgeService.exitToL1Private(EthAddress.ZERO, balanceBefore.toString(), {
      userAccount: deployerAccount,
      useRawAmount: true,
      resolveSpendMetadata,
    })
    await result.txPromise

    const balanceAfter = await tokenService.getBalance(deployerAccount)
    expect(balanceAfter).toBe(0n)
  })

  it("should fail when exiting more than available balance", async () => {
    const result = await bridgeService.exitToL1Private(EthAddress.ZERO, "1", {
      userAccount: deployerAccount,
      useRawAmount: true,
      resolveSpendMetadata,
    })
    await expect(result.txPromise).rejects.toThrow()
  })
})
