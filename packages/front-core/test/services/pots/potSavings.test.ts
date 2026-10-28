// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  derivePotSigningPubkey,
  payoutTicketProblem,
  potEscrowNonce,
  type PotArrival,
} from "@obsidion/sdk"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import { SkyRoute, predictSkyEscrowAddressLocally } from "@oxide/experiments/sky/sky_savings.js"
import type { Address, Hex } from "viem"
import { deriveSkyEscrowSalts } from "../../../src/oxide/oxideAccountKeys"
import {
  POT_TICKET_TTL_SECONDS,
  PotRunDriver,
  buildPotDepositEscrow,
  buildPotPayoutTicket,
  findPotDepositEscrows,
  landPotPayouts,
  POT_DEPOSIT_ADDRESS_REUSE_MS,
  POT_DEPOSIT_REBROADCAST_MS,
  pickPayoutTicket,
  potDaiValues,
  potDepositAddressReusable,
  potDepositNeedsRebroadcast,
  potMoney,
  scanPotArrivals,
  scanPotSavings,
  unknownPotCredits,
  ticketNeedsRefresh,
} from "../../../src/core/services/pots"

let addressSeed = 0x1000n
const nextAddress = () => AztecAddress.fromBigIntUnsafe(addressSeed++)
const eth = (v: bigint) => EthAddress.fromString(`0x${v.toString(16).padStart(40, "0")}`)
const FACTORY = "0x00000000000000000000000000000000000fac70" as Address
const EXECUTOR = eth(0x5e1n)
const DAI = eth(0xda1n)
const CHAIN = { chainId: new Fr(31337n), version: new Fr(1n) }
const NOW = 1_900_000_000n
const E18 = 10n ** 18n
const QUOTE = {
  escrowTip: E18,
  releaseTip: 2n * E18,
  withdrawalCutShares: 10n ** 16n,
  depositCut: 10n ** 17n,
  // A share redeems for 1.25 DAI.
  sharePrice: 125n * 10n ** 16n,
}
const arrival = (memberIndex: number, leafIndex: bigint, amount = 10n): PotArrival => ({
  memberIndex,
  leafIndex,
  amount,
})

async function ticketFor(over: Partial<Parameters<typeof buildPotPayoutTicket>[0]> = {}) {
  const masterSecret = Fr.random()
  const member = nextAddress()
  const potAddress = nextAddress()
  const args = {
    masterSecret,
    member,
    recoveryAccount: eth(0xbeefn),
    potAddress,
    ...CHAIN,
    slot: 2,
    k: 3,
    factory: FACTORY,
    l1Executor: EXECUTOR,
    dai: DAI,
    quote: QUOTE,
    now: NOW,
    ...over,
  }
  return { args, ticket: await buildPotPayoutTicket(args) }
}

describe("payout tickets", () => {
  it("names the member's own deposit and prices its minimum at ten times one push's fees", async () => {
    const { args, ticket } = await ticketFor()
    const nonce = potEscrowNonce(args.masterSecret, args.potAddress, 2, 3)
    expect(ticket.destination.escrowArgs.nonce).toBe(nonce)
    const salts = deriveSkyEscrowSalts(args.masterSecret, nonce)
    expect(ticket.destination.escrowArgs.recipientCommitment).toBe(
      (await computeRecipientCommitment(salts.recipient, args.member)).toString(),
    )
    // Tips are the quote plus 10%: 1.1 and 2.2 DAI. With the 0.1 DAI deposit cut, 3.4 DAI is
    // 2.72 shares at 1.25, plus the 0.01 share withdrawal cut.
    expect(ticket.destination.escrowArgs.relayerTip).toBe(11n * 10n ** 17n)
    expect(ticket.destination.releaseTip).toBe(22n * 10n ** 17n)
    expect(ticket.minOut).toBe(10n * (272n * 10n ** 16n + 10n ** 16n))
    expect(ticket.validUntil).toBe(NOW + POT_TICKET_TTL_SECONDS)
    expect(
      await payoutTicketProblem(ticket, {
        potAddress: args.potAddress,
        ...CHAIN,
        slot: 2,
        pubkey: await derivePotSigningPubkey(args.masterSecret),
        l1Executor: EXECUTOR,
        factory: FACTORY,
        dai: DAI,
        now: NOW,
      }),
    ).toBeNull()
  })

  it("refreshes near expiry or when a quote outgrows its tips, and picks the newest that covers", async () => {
    const { ticket } = await ticketFor()
    const quote = { escrowTip: QUOTE.escrowTip, releaseTip: QUOTE.releaseTip }
    expect(ticketNeedsRefresh(undefined, { now: NOW, quote })).toBe(true)
    expect(ticketNeedsRefresh(ticket, { now: NOW, quote })).toBe(false)
    expect(ticketNeedsRefresh(ticket, { now: ticket.validUntil - 3600n, quote })).toBe(true)
    expect(ticketNeedsRefresh(ticket, { now: NOW, quote: { ...quote, escrowTip: 2n * E18 } })).toBe(
      true,
    )
    const { ticket: newer } = await ticketFor({ now: NOW + 100n })
    expect(pickPayoutTicket([ticket, newer], { now: NOW, quote })).toBe(newer)
    expect(pickPayoutTicket([ticket], { now: ticket.validUntil, quote })).toBeUndefined()
    expect(
      pickPayoutTicket([ticket, newer], { now: NOW, quote: { ...quote, releaseTip: 5n * E18 } }),
    ).toBeUndefined()
  })
})

describe("arrivals", () => {
  it("leaves pending arrivals out of the cash and values the pot at the share price", () => {
    const money = { held: 1_000n, slots: [300n, 400n], pending: [arrival(0, 1n, 100n)] }
    expect(potMoney(money)).toEqual({ cash: 900n, pending: 100n, unattributed: 200n })
    const dai = potDaiValues(
      { ...money, held: 4n * E18, slots: [E18], pending: [] },
      QUOTE.sharePrice,
    )
    expect(dai.total).toBe(5n * E18)
    expect(dai.slots).toEqual([125n * 10n ** 16n])
  })

  it("maps deposits under the member commitments to their slots", async () => {
    const c = ["0x" + "0a".repeat(32), "0x" + "0b".repeat(32)] as Hex[]
    const getContractEvents = vi.fn(async () => [
      { args: { recipientCommitment: c[1], index: 7n, amount: 9n } },
      { args: { recipientCommitment: "0x" + "0c".repeat(32), index: 8n, amount: 9n } },
    ])
    const client = {
      getContractEvents,
      getBlockNumber: async () => 100n,
      getBlock: async () => ({ number: 90n }),
    }
    const { arrivals, scanFrom } = await scanPotArrivals(client as never, {
      portal: "0x00000000000000000000000000000000000000aa",
      commitments: c,
      fromBlock: 10n,
    })
    expect(arrivals).toEqual([arrival(1, 7n, 9n)])
    expect(scanFrom).toBe(91n)
    expect(getContractEvents).toHaveBeenCalledWith(
      expect.objectContaining({ args: { recipientCommitment: c }, fromBlock: 10n, toBlock: 100n }),
    )
  })

  it("names the credits a signer's own scan does not hold", () => {
    const seen = [arrival(0, 1n, 5n), arrival(1, 2n, 6n)]
    expect(unknownPotCredits([arrival(1, 2n, 6n)], seen)).toEqual([])
    expect(unknownPotCredits([arrival(1, 2n, 7n), arrival(0, 3n, 5n)], seen)).toEqual([
      arrival(1, 2n, 7n),
      arrival(0, 3n, 5n),
    ])
  })

  it("parks what it can and sends nothing", async () => {
    const a = arrival(0, 1n)
    const b = arrival(1, 2n)
    const c = arrival(1, 3n)
    const result = await scanPotSavings({
      scan: async () => [a, b, c],
      credited: async () => [true, false, false],
      park: async (x) => {
        if (x === c) throw new Error("No L1 to L2 message found")
      },
    })
    expect(result).toEqual({ pending: [b, c], parked: [b] })
  })
})

describe("deposit address rotation", () => {
  const fresh = { createdAtMs: 0, balance: 0n, tipCovers: true, nowMs: 60_000 }

  it("shows an address again only while nothing reached it, it is young and its tip covers", () => {
    expect(potDepositAddressReusable(fresh)).toBe(true)
    expect(potDepositAddressReusable({ ...fresh, balance: 1n })).toBe(false)
    expect(potDepositAddressReusable({ ...fresh, fundedAtMs: 30_000 })).toBe(false)
    expect(potDepositAddressReusable({ ...fresh, tipCovers: false })).toBe(false)
    expect(potDepositAddressReusable({ ...fresh, nowMs: POT_DEPOSIT_ADDRESS_REUSE_MS })).toBe(false)
  })

  it("broadcasts a funded escrow's run again at most every 30 minutes", () => {
    const funded = { balance: 50n, relayerTip: 5n, nowMs: 10 * POT_DEPOSIT_REBROADCAST_MS }
    expect(potDepositNeedsRebroadcast(funded)).toBe(true)
    expect(potDepositNeedsRebroadcast({ ...funded, broadcastAtMs: funded.nowMs - 60_000 })).toBe(
      false,
    )
    expect(
      potDepositNeedsRebroadcast({
        ...funded,
        broadcastAtMs: funded.nowMs - POT_DEPOSIT_REBROADCAST_MS,
      }),
    ).toBe(true)
    expect(potDepositNeedsRebroadcast({ ...funded, balance: 5n })).toBe(false)
  })
})

describe("landPotPayouts", () => {
  it("claims every deposit under each ticket with its nonce's salt, once", async () => {
    const { args, ticket } = await ticketFor()
    const commitment = ticket.destination.escrowArgs.recipientCommitment
    const client = {
      getContractEvents: async () => [
        { args: { recipientCommitment: commitment, index: 4n, amount: 10n } },
        { args: { recipientCommitment: commitment, index: 5n, amount: 11n } },
      ],
      getBlockNumber: async () => 50n,
      getBlock: async () => ({ number: 40n }),
    }
    const claimSweptDeposit = vi.fn(async (p: { inboxIndex: bigint }) => {
      if (p.inboxIndex === 5n) throw new Error("deposit already stored")
    })
    const result = await landPotPayouts({
      client: client as never,
      daiPortal: "0x00000000000000000000000000000000000000dd",
      fromBlock: 1n,
      tickets: [ticket],
      claimed: new Set(["3"]),
      claimer: { claimSweptDeposit: claimSweptDeposit as never },
      member: args.member,
      masterSecret: args.masterSecret,
    })
    expect(result.claimed).toEqual(["4", "5"])
    expect(result.landed.map((d) => [d.inboxIndex, d.amount])).toEqual([
      [4n, 10n],
      [5n, 11n],
    ])
    expect(result.error).toBeUndefined()
    expect(claimSweptDeposit).toHaveBeenCalledWith(
      expect.objectContaining({
        inboxIndex: 4n,
        recipient: args.member,
        sharedSecretSalt: deriveSkyEscrowSalts(
          args.masterSecret,
          ticket.destination.escrowArgs.nonce,
        ).recipient,
      }),
    )
  })
})

describe("PotRunDriver", () => {
  const timers = () => {
    const pending: { fn: () => void; ms: number }[] = []
    return {
      pending,
      setTimer: (fn: () => void, ms: number) => {
        const t = { fn, ms }
        pending.push(t)
        return t
      },
      clearTimer: (t: unknown) => {
        const i = pending.indexOf(t as never)
        if (i >= 0) pending.splice(i, 1)
      },
    }
  }

  it("runs one pass per pot at a time and folds requests into one more pass", async () => {
    let release!: () => void
    const runs: string[] = []
    const run = vi.fn(async (pot: string) => {
      runs.push(pot)
      if (runs.length === 1) await new Promise<void>((r) => (release = r))
    })
    const driver = new PotRunDriver({ run, ...timers() })
    const first = driver.request("0xPOT")
    const second = driver.request("0xpot")
    const third = driver.request("0xpot")
    const other = driver.request("0xother")
    expect(driver.busy("0xpot")).toBe(true)
    await other
    release()
    await Promise.all([first, second, third])
    expect(runs).toEqual(["0xpot", "0xother", "0xpot"])
  })

  it("retries a failed pass after a growing wait, and stops", async () => {
    const t = timers()
    const errors: unknown[] = []
    let fail = 2
    const run = vi.fn(async () => {
      if (fail-- > 0) throw new Error("not yet")
    })
    const driver = new PotRunDriver({
      run,
      retryDelaysMs: [10, 20],
      onError: (_, e) => errors.push(e),
      ...t,
    })
    await driver.request("0xpot")
    expect(t.pending.map((p) => p.ms)).toEqual([10])
    t.pending.shift()!.fn()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(t.pending.map((p) => p.ms)).toEqual([20]))
    t.pending.shift()!.fn()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    expect(t.pending).toHaveLength(0)
    expect(errors).toHaveLength(2)

    fail = 1
    await driver.request("0xpot")
    expect(t.pending).toHaveLength(1)
    driver.stop()
    expect(t.pending).toHaveLength(0)
    await driver.request("0xpot")
    expect(run).toHaveBeenCalledTimes(4)
  })
})

describe("L1 deposit addresses", () => {
  it("predicts a stake escrow that deposits to the pot under the member's commitment", async () => {
    const masterSecret = Fr.random()
    const potAddress = nextAddress()
    const arrivalCommitment = new Fr(0xc0ffeen)
    const built = await buildPotDepositEscrow({
      masterSecret,
      potAddress,
      memberIndex: 1,
      k: 4,
      arrivalCommitment,
      recoveryAccount: eth(0xbeefn),
      factory: FACTORY,
      relayerTip: E18,
      dai: DAI,
    })
    const nonce = potEscrowNonce(masterSecret, potAddress, 1, 4)
    expect(built.escrowArgs).toEqual({
      route: SkyRoute.Stake,
      recipientCommitment: arrivalCommitment.toString(),
      recoveryCommitment: deriveRecoveryCommitment(
        deriveSkyEscrowSalts(masterSecret, nonce).recovery,
        eth(0xbeefn),
      ).toString(),
      relayerTip: E18,
      nonce,
    })
    expect(built.escrow.toLowerCase()).toBe(
      predictSkyEscrowAddressLocally(FACTORY, built.escrowArgs).toLowerCase(),
    )
    expect(built.run.payoutToken.equals(DAI)).toBe(true)
  })

  it("restores used addresses over every rung until twenty empty counters", async () => {
    const escrowAt = async (k: number, tip: bigint) => `${k}:${tip}` as Address
    const used = new Set([`0:${E18}`, `3:${2n * E18}`, `3:${E18 / 2n}`])
    const seen: string[] = []
    const { found, next } = await findPotDepositEscrows({
      escrowAt,
      used: async (a) => (seen.push(a), used.has(a)),
    })
    expect(found.map((f) => f.escrow)).toEqual([`0:${E18}`, `3:${E18 / 2n}`, `3:${2n * E18}`])
    expect(next).toBe(4)
    // Counters 0 to 23: the last used one is 3, then twenty empty ones.
    expect(new Set(seen.map((a) => a.split(":")[0])).size).toBe(24)
  })
})
