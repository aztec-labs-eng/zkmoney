import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"

import type { TokenService } from "../../src/index.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"

const L1_RECIPIENT = EthAddress.fromString(`0x${"11".repeat(20)}`)

describe("TokenService — exitToL1Private", () => {
  let withdrawal: OxideTokenSandbox["withdrawal"]
  let tokenService: TokenService
  let deployerAccount: BaseAccount
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({ initialFundHuman: "500" })
    withdrawal = sandbox.withdrawal
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    deployerAccount = sandbox.accounts[0]!
  })

  it("should exit tokens to L1 and reduce private balance", async () => {
    const exitRawAmount = 1_000_000_000_000_000_000n

    const balanceBefore = await tokenService.getBalance(deployerAccount)
    expect(balanceBefore).toBeGreaterThanOrEqual(exitRawAmount)

    const result = await tokenService.exitToL1Private(L1_RECIPIENT, exitRawAmount.toString(), {
      withdrawal,
      userAccount: deployerAccount,
      useRawAmount: true,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    const settled = await result.txPromise

    expect(settled.blockNumber).toBeGreaterThan(0)

    expect(settled.amount).toBe(exitRawAmount)
    expect(settled.humanReadableAmount.length).toBeGreaterThan(0)
    expect(settled.l1Recipient.toLowerCase()).toBe(L1_RECIPIENT.toString().toLowerCase())
    expect(settled.txHash).toMatch(/^0x[0-9a-fA-F]+$/)

    const balanceAfter = await tokenService.getBalance(deployerAccount)
    expect(balanceBefore - balanceAfter).toBe(exitRawAmount)
  })

  it("should exit full balance to L1", async () => {
    const balanceBefore = await tokenService.getBalance(deployerAccount)
    expect(balanceBefore).toBeGreaterThan(0n)

    const result = await tokenService.exitToL1Private(L1_RECIPIENT, balanceBefore.toString(), {
      withdrawal,
      userAccount: deployerAccount,
      useRawAmount: true,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    await result.txPromise

    const balanceAfter = await tokenService.getBalance(deployerAccount)
    expect(balanceAfter).toBe(0n)
  })

  it("should fail when exiting more than available balance", async () => {
    const result = await tokenService.exitToL1Private(L1_RECIPIENT, "1", {
      withdrawal,
      userAccount: deployerAccount,
      useRawAmount: true,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    await expect(result.txPromise).rejects.toThrow()
  })
})
