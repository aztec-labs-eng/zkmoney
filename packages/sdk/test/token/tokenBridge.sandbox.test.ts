import { beforeAll, describe, expect, it } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { erc20Abi, type Address } from "viem"

import {
  priceLatencyTip,
  relayDeadline,
  type RequestedRelay,
  type TokenService,
} from "../../src/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { TIMEOUT } from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { aztecBalanceOf, relayRemainderOf } from "../utils/relay/relayFixture.js"
import {
  fundedSandboxUser,
  setupSandboxExits,
  type SandboxExits,
} from "../utils/relay/sandboxExits.js"
import { HARNESS_WITHDRAWAL_FEE } from "../utils/tee/oxidePortalHarness.js"

// A non-zero L1 recipient: the OxideToken `withdraw` circuit rejects a zero one.
const L1_RECIPIENT = EthAddress.fromString(`0x${"11".repeat(20)}`)
const ONE = 10n ** 18n
const FUNDED = 5n * ONE

describe("TokenService — exitToL1PrivateSponsored", () => {
  let exits: SandboxExits
  let tokenService: TokenService
  let user: ObsidionAccount
  /** What the recipient holds of the token on L1. */
  let recipientBalance: () => Promise<bigint>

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
    recipientBalance = () =>
      exits.relay.l1.readContract({
        address: sandbox.oxideStack.l1Deployment.testToken as Address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [L1_RECIPIENT.toString()],
      })
  }, TIMEOUT)

  // First, while the relayer has no other release to run: the FPC's remainder is this one's alone.
  it("should release a faster exit, and return a latency tip no early proof earned", async () => {
    const { relay, fpc } = exits
    const { release, ...payout } = await exits.withdrawal()
    const tip = priceLatencyTip(release.quote.inputs, 1n)
    const requests: RequestedRelay[] = []
    await tokenService.exitToL1PrivateSponsored(
      L1_RECIPIENT,
      ONE.toString(),
      await exits.sponsor(user.getAddress()),
      {
        userAccount: user,
        useRawAmount: true,
        withdrawal: {
          ...payout,
          release: {
            ...release,
            latency: { tip, deadline: relayDeadline(release.quote.chainNow) },
          },
        },
        onTxHash: (_hash, { relays = [] }) => {
          requests.push(...relays)
          return Promise.resolve()
        },
      },
    )
    expect(requests).toHaveLength(1)
    const [request] = requests as [RequestedRelay]

    // The relay tip covers the relayer's claim with the latency tip in it, so the relayer runs it.
    const before = await recipientBalance()
    await exits.release(request)
    expect((await recipientBalance()) - before).toBe(ONE - HARNESS_WITHDRAWAL_FEE)

    // The claim pays the relayer for the call alone. All else the FPC locked comes back to it.
    await relay.pollRelayer()
    const paid = await aztecBalanceOf(relay, relay.relayerAddress)
    expect(paid).toBeGreaterThan(0n)
    const returned = await relayRemainderOf(relay, fpc.fpcAddress)
    expect(returned).toBe(request.maxCost - paid)
    expect(returned).toBeGreaterThan(tip)
  })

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
