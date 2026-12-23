import { beforeAll, describe, expect, it } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"

import type { TokenService } from "../../src/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { TIMEOUT } from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import {
  fundedSandboxUser,
  setupSandboxExits,
  type SandboxExits,
} from "../utils/relay/sandboxExits.js"

// A non-zero L1 recipient. The OxideToken `withdraw` circuit rejects a zero
// recipient; these tests only assert the recipient round-trips through the SDK
// and never release the burn on L1, so a fixed placeholder suffices.
const L1_RECIPIENT = EthAddress.fromString(`0x${"11".repeat(20)}`)
const ONE = 10n ** 18n
const FUNDED = 5n * ONE

describe("TokenService — exitToL1PrivateSponsored", () => {
  let exits: SandboxExits
  let tokenService: TokenService
  let user: ObsidionAccount

  /** Burns `amount` of the user's balance on the exit rail. */
  const exit = async (amount: bigint) =>
    tokenService.exitToL1PrivateSponsored(
      L1_RECIPIENT,
      amount.toString(),
      await exits.sponsor(user.getAddress()),
      { userAccount: user, useRawAmount: true, withdrawal: await exits.withdrawal() },
    )

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({ initialFundHuman: "500" })
    tokenService = sandbox.tokenService
    exits = await setupSandboxExits(sandbox)
    user = await fundedSandboxUser(sandbox, FUNDED)
  }, TIMEOUT)

  it("should exit tokens to L1 and reduce private balance", async () => {
    // Must stay above the executor's fee, which the payout takes out of it.
    const exitRawAmount = ONE

    const balanceBefore = await tokenService.getBalance(user)
    expect(balanceBefore).toBeGreaterThanOrEqual(exitRawAmount)

    const settled = await exit(exitRawAmount)

    // The settled result must surface the L2 blockNumber so callers can
    // hand it to whatever tracks the exit's release on L1.
    expect(settled.blockNumber).toBeGreaterThan(0)

    // Callers depend on `amount` / `humanReadableAmount` / `l1Recipient` on
    // the settled result.
    expect(settled.amount).toBe(exitRawAmount)
    expect(settled.humanReadableAmount.length).toBeGreaterThan(0)
    expect(settled.l1Recipient.toLowerCase()).toBe(L1_RECIPIENT.toString().toLowerCase())
    expect(settled.txHash).toMatch(/^0x[0-9a-fA-F]+$/)

    const balanceAfter = await tokenService.getBalance(user)
    expect(balanceBefore - balanceAfter).toBe(exitRawAmount)
  })

  it("should exit full balance to L1", async () => {
    const balanceBefore = await tokenService.getBalance(user)
    expect(balanceBefore).toBeGreaterThan(0n)

    await exit(balanceBefore)

    const balanceAfter = await tokenService.getBalance(user)
    expect(balanceAfter).toBe(0n)
  })

  it("should fail when exiting more than available balance", async () => {
    // Balance is 0 after previous test — any amount the payout takes should fail
    await expect(exit(ONE)).rejects.toThrow(/Balance too low/)
  })
})
