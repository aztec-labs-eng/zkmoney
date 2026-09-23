import { beforeAll, describe, expect, it } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"

import { TokenService } from "../../src/index.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxideTokenSandbox.js"

// A non-zero L1 recipient. The OxideToken `withdraw` circuit rejects a zero
// recipient; these tests only assert the recipient round-trips through the SDK
// and never claim it on L1, so a fixed placeholder suffices.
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
    // 1 token at 18 decimals. Must stay above WITHDRAW_PROCESSOR_TIP — the circuit
    // asserts `processor_tip + prover_tip <= amount`.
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

    expect(result.txHash).toBeDefined()
    // The settled result must surface the L2 blockNumber so callers can
    // hand it to whatever finalizes the exit on L1.
    expect(typeof settled.blockNumber).toBe("number")
    expect(settled.blockNumber).toBeGreaterThan(0)

    // The mobile hook also depends on `amount` / `humanReadableAmount` /
    // `l1Recipient` on the settled result — a silent SDK regression that
    // dropped any of these would surface on-device as "upgrade the sdk
    // patch" runtime errors. Lock the full shape here.
    expect(typeof settled.amount).toBe("bigint")
    expect(settled.amount).toBe(exitRawAmount)
    expect(typeof settled.humanReadableAmount).toBe("string")
    expect(settled.humanReadableAmount.length).toBeGreaterThan(0)
    expect(typeof settled.l1Recipient).toBe("string")
    expect(settled.l1Recipient.toLowerCase()).toBe(L1_RECIPIENT.toString().toLowerCase())
    expect(typeof settled.txHash).toBe("string")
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
    // Balance is 0 after previous test — any amount should fail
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
