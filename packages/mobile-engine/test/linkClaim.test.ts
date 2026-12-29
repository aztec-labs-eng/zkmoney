import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  Network,
  REGISTRATION_SCHEDULE_DEFAULTS,
  tokenDecimalsForNetwork,
} from "@obsidion/core/constants"
import { memoryStore, type ArrivalGrid, type OperationRecord } from "@obsidion/front-core/headless"
import type { PaymentLink } from "@obsidion/wallet-features/paylink/types"
import { encodePaylinkInline } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import {
  lastClaim,
  linkClaimView,
  linkSignUp,
  openLinkClaims,
  receivedBy,
  runningSince,
  type HeardTime,
  type LinkRead,
  type VisitorReads,
} from "../src/app/linkClaim"
import type { HeldLink } from "../src/app/links"
import type { LinkSplit } from "../src/protocol"

const HELD: HeldLink = { kind: "paylink", id: "link-1", fragment: "secret" }
const NETWORK = Network.SANDBOX
const DECIMALS = tokenDecimalsForNetwork(NETWORK)
const GRID: ArrivalGrid = { l1GenesisTime: 0, slotDuration: 36 }
/** The chain's time, heard by the phone at `at`. */
const TIME: HeardTime = { seconds: 1_000_000, lead: undefined, at: 5_000_000 }

const link = (over: Partial<PaymentLink> = {}): PaymentLink => ({
  url: "https://zk.money/link#secret",
  fragment: "secret",
  status: "unclaimed",
  flavor: "direct",
  ...over,
})
const read = (over: Partial<LinkRead> = {}): LinkRead => ({
  held: HELD,
  link: null,
  seedOnly: false,
  readSettled: false,
  noteMissed: false,
  ...over,
})

describe("a sign-up's offer while nobody is signed in", () => {
  const unit = 10n ** BigInt(DECIMALS)
  const OFFER = {
    threshold: (3n * unit).toString(),
    schedule: { fee: (unit / 2n).toString(), minDeposit: "0" },
  }
  const ready = <T>(value: T) => ({ status: "ready" as const, value, refreshing: false })
  const unclaimed = (amount: string, over: Partial<VisitorReads> = {}) =>
    read({
      readSettled: true,
      fragment: HELD.fragment,
      link: link({ amount }),
      visitor: {
        ticketOffer: ready(OFFER),
        voucher: ready(1),
        spent: false,
        withdrawalFee: unit / 100n,
        ...over,
      },
    })
  const offer = (r: LinkRead, signedIn = false) =>
    linkClaimView(r, TIME, undefined, NETWORK, signedIn).signUp

  it.each<[string, LinkRead, object]>([
    ["a ticket for a link at the threshold", unclaimed("3"), { offer: "ticket" }],
    [
      "the drawn tag's price for a link below the threshold",
      unclaimed("2"),
      { offer: "paid", why: "belowThreshold" },
    ],
    [
      "the drawn tag's price when no ticket is on offer",
      unclaimed("10", { ticketOffer: ready(null) }),
      { offer: "paid", why: "noOffer" },
    ],
    [
      "the drawn tag's price for a ticket this phone saw spent",
      unclaimed("10", { spent: true }),
      { offer: "paid", why: "spent" },
    ],
    [
      "nothing toward the account when the note is less than the tag's price",
      unclaimed("0.5", { ticketOffer: ready(null) }),
      { offer: "none", why: "short" },
    ],
    [
      "nothing toward the account when the link holds no voucher",
      unclaimed("10", { voucher: ready(0) }),
      { offer: "none", why: "noVoucher" },
    ],
    [
      "a retry when the offer's read failed",
      unclaimed("5", {
        ticketOffer: { status: "failed", error: new Error("down"), refreshing: false },
      }),
      { offer: "unread" },
    ],
    [
      "a retry when the withdrawal fee's read failed and only the tag's price could pay",
      unclaimed("10", { ticketOffer: ready(null), withdrawalFee: null }),
      { offer: "unread" },
    ],
    [
      "a retry once the reads settled without the note's amount",
      { ...unclaimed("5"), link: link({}) },
      { offer: "unread" },
    ],
  ])("offers %s", (_, r, expected) => {
    expect(offer(r)).toMatchObject(expected)
  })

  it("offers nothing while the voucher or the tag's price is read, once signed in, or for a claimed link", () => {
    expect(offer(unclaimed("5", { voucher: undefined }))).toBeUndefined()
    expect(
      offer(unclaimed("10", { ticketOffer: ready(null), withdrawalFee: undefined })),
    ).toBeUndefined()
    expect(offer(unclaimed("5"), true)).toBeUndefined()
    expect(
      offer({ ...unclaimed("5"), link: link({ amount: "5", status: "claimed" }) }),
    ).toBeUndefined()
  })

  /** The review's three rows, which add up to the link. */
  const total = ({ tag, network, balance }: LinkSplit) =>
    BigInt(tag.atomic) + BigInt(network.atomic) + BigInt(balance.atomic)

  it("offers the bound account's log-in once a sign-up was interrupted, with the ticket's marker", () => {
    const bound = unclaimed("3", { bound: "new" })
    expect(linkSignUp(bound, DECIMALS)).toEqual({
      view: { offer: "resume", credentialId: "new" },
      marker: linkSignUp(unclaimed("3"), DECIMALS)?.marker,
    })
    expect(linkSignUp(bound, DECIMALS)?.marker).not.toHaveProperty("paid")
  })

  it("splits a ticket's link between the network's part and the new account, with the tag free", () => {
    const view = offer(unclaimed("5"))
    if (view?.offer !== "ticket" || !view.split) throw new Error("no priced ticket")
    expect(total(view.split)).toBe(5n * unit)
    expect(view.split.tag.atomic).toBe("0")
    expect(BigInt(view.split.network.atomic)).toBeGreaterThan(BigInt(OFFER.schedule.fee))
  })

  it("splits a link that pays the drawn tag's own price between the network and the account", () => {
    const view = offer(unclaimed("10", { ticketOffer: ready(null) }))
    if (view?.offer !== "paid") throw new Error("no priced tag")
    const drawn = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag
    expect(total(view.split)).toBe(10n * unit)
    expect(BigInt(view.split.network.atomic)).toBeGreaterThan(drawn.fee)
  })

  it("prices a @tag the person picks as a chosen name, out of the same link", () => {
    const view = offer(unclaimed("10", { ticketOffer: ready(null) }))
    if (view?.offer !== "paid" || !view.chosenSplit) throw new Error("no priced chosen tag")
    const { standard, earned_tag } = REGISTRATION_SCHEDULE_DEFAULTS
    expect(total(view.chosenSplit)).toBe(10n * unit)
    expect(BigInt(view.chosenSplit.tag.atomic)).toBe(standard.fee - earned_tag.fee)
    expect(view.chosenSplit.network).toEqual(view.split.network)
  })
})

describe("linkClaimView", () => {
  it.each<[string, LinkRead, boolean, object]>([
    ["a link still read", read(), false, { reading: true, status: "unclaimed", signedIn: false }],
    [
      "a link that doesn't decode",
      read({ refused: "unreadable", readSettled: true }),
      false,
      { refused: "unreadable", reading: false },
    ],
    [
      "an open link's amount, sender and window",
      read({
        readSettled: true,
        link: link({
          amount: "25",
          senderTag: "leo",
          memo: "Lunch",
          claimableFrom: TIME.seconds - 3_600,
          claimableUntil: TIME.seconds + 60,
        }),
      }),
      true,
      {
        reading: false,
        amount: {
          atomic: (25n * 10n ** BigInt(DECIMALS)).toString(),
          symbol: "DAI",
          decimals: DECIMALS,
        },
        senderTag: "leo",
        memo: "Lunch",
        open: true,
        closesAt: TIME.at + 60_000,
        signedIn: true,
      },
    ],
    [
      "a link past its window",
      read({ readSettled: true, link: link({ claimableUntil: TIME.seconds - 1 }) }),
      true,
      { status: "expired" },
    ],
    [
      "a link in a token no deployment lists as retired, which can't be claimed",
      read({ readSettled: true, link: link({ status: "unrecognized" }) }),
      true,
      { status: "retired" },
    ],
    [
      "an amount the reads found while they go on",
      read({ link: link({ amount: "25" }) }),
      true,
      { reading: false, amount: { atomic: (25n * 10n ** BigInt(DECIMALS)).toString() } },
    ],
    [
      "the account's own claim that landed, and the @tag it paid for registering",
      read({
        readSettled: true,
        link: link({ amount: "10", status: "claimed" }),
        claim: { state: "claimed", txHash: "0x1", auto: true },
        registering: "quiet-otter",
      }),
      true,
      { claim: { state: "claimed", auto: true }, registering: "quiet-otter" },
    ],
    [
      "a missed note and a failed claim",
      read({
        readSettled: true,
        noteMissed: true,
        link: link({ amount: "25" }),
        claim: { state: "failed", failure: { code: "unknown" } },
      }),
      true,
      { noteMissed: true, claim: { state: "failed", failure: { code: "unknown" } } },
    ],
  ])("shows %s", (_, r, signedIn, view) => {
    expect(linkClaimView(r, TIME, undefined, NETWORK, signedIn)).toMatchObject({
      id: HELD.id,
      ...view,
    })
  })

  it("never carries the fragment", () => {
    const view = linkClaimView(
      read({ readSettled: true, link: link({ amount: "1" }) }),
      TIME,
      undefined,
      NETWORK,
      true,
    )
    expect(JSON.stringify(view)).not.toContain(HELD.fragment)
  })

  it.each([
    ["only this page's earlier read", { seedOnly: true }],
    ["a missed note", { noteMissed: true }],
  ])("offers no window off %s", (_, over) => {
    const open = link({ claimableFrom: TIME.seconds - 3_600 })
    const view = linkClaimView(
      read({ readSettled: true, link: open, ...over }),
      TIME,
      GRID,
      NETWORK,
      true,
    )
    expect(view).not.toHaveProperty("open")
    expect(view).not.toHaveProperty("opensAt")
    expect(view.reading).toBe(false)
  })

  it("leaves the window out while the chain's time is unknown", () => {
    const view = linkClaimView(
      read({ readSettled: true, link: link({ claimableFrom: 1, claimableUntil: 2 }) }),
      undefined,
      GRID,
      NETWORK,
      false,
    )
    expect(view).not.toHaveProperty("open")
    expect(view).not.toHaveProperty("opensAt")
    expect(view).not.toHaveProperty("closesAt")
    expect(view.status).toBe("unclaimed")
  })
})

describe("following a claim that already runs", () => {
  const op = (state: string, startedAt: number, linkId?: string) =>
    ({
      operationId: `op-${startedAt}`,
      kind: linkId ? "paylink-claim" : undefined,
      state,
      startedAt,
      payload: linkId && { linkId },
    } as unknown as OperationRecord)

  it.each([
    ["the first try", []],
    ["a try after one that failed", [op("failed", 50, "l1")]],
  ])("finds %s once its Operation names the link", (_, earlier) => {
    const since = runningSince([...earlier, op("local", 100)], "l1")
    expect(lastClaim([...earlier, op("local", 100)], "l1", since)).toBeUndefined()
    const landed = op("settled", 100, "l1")
    expect(lastClaim([...earlier, landed], "l1", since)).toBe(landed)
  })

  it("finds the claim that landed while its run was still ending", () => {
    const landed = op("settled", 100, "l1")
    expect(lastClaim([landed], "l1", runningSince([landed], "l1"))).toBe(landed)
  })
})

describe("what a claim left the account", () => {
  const units = (whole: bigint, cents = 0n) =>
    whole * 10n ** BigInt(DECIMALS) + cents * 10n ** BigInt(DECIMALS - 2)
  const claim = {
    kind: "paylink-claim",
    operationId: "op-1",
    payload: { amountAtomic: units(10n).toString() },
  } as Parameters<typeof receivedBy>[1]
  const session = (burns: object[]) =>
    ({
      withdrawals: { list: memoryStore({ records: burns }) },
      page: { config: { network: NETWORK } },
    } as unknown as Parameters<typeof receivedBy>[0])

  it("is the paylink less the burn that paid the registration, which rides the claim", () => {
    const burn = {
      operationId: "op-1",
      intent: "registration",
      rawAmount: units(0n, 71n).toString(),
    }
    expect(receivedBy(session([burn]), claim)).toEqual({
      atomic: units(9n, 29n).toString(),
      symbol: "DAI",
      decimals: DECIMALS,
    })
  })

  it("counts the part of the burn the registration deposits back, but not the bridge's dust", () => {
    const burn = (returned: bigint) => ({
      operationId: "op-1",
      intent: "registration",
      rawAmount: units(0n, 86n).toString(),
      returned: returned.toString(),
    })
    const left = (returned: bigint) => receivedBy(session([burn(returned)]), claim)?.atomic
    expect(left(units(0n, 15n))).toBe(units(9n, 29n).toString())
    expect(left(GOLDEN_TICKET_BRIDGE_REMAINDER)).toBe(units(9n, 14n).toString())
  })

  it("says nothing for a claim that paid for no registration", () => {
    const other = { operationId: "op-2", intent: "registration", rawAmount: "1" }
    expect(receivedBy(session([other]), claim)).toBeUndefined()
  })
})

describe("the claim window", () => {
  // On GRID a slot starts every 36 s, and a block lands 4 s before the time it carries.
  const LEAD = 4
  /** The block carrying 999_972 s, which landed at 999_968 s by the phone's clock. */
  const landed: HeardTime = { seconds: 999_972, lead: LEAD, at: 999_968_700 }
  // The window opens at 1_000_000 s plus the 30 s margin, so with the block that carries
  // 1_000_044 s and lands at 1_000_040 s.
  const shut = read({ readSettled: true, link: link({ claimableFrom: 1_000_000 }) })
  const OPENS_AT = 1_000_040_000
  const view = (time: HeardTime) => linkClaimView(shut, time, GRID, NETWORK, true)

  it("counts down to the block that opens the window, and keeps Claim shut until then", () => {
    expect(view(landed)).toMatchObject({ opensAt: OPENS_AT })
    expect(view(landed)).not.toHaveProperty("open")
  })

  it("keeps the same moment when the chain's time reaches the phone late", () => {
    const heardLate = { ...landed, at: landed.at + 4_300 }
    const nextBlock = { seconds: 1_000_008, lead: LEAD, at: 1_000_004_000 + 4_900 }
    expect([view(heardLate).opensAt, view(nextBlock).opensAt]).toEqual([OPENS_AT, OPENS_AT])
  })

  it("keeps Claim shut while the countdown has run out but the opening block hasn't landed", () => {
    const lastShutBlock = { seconds: 1_000_008, lead: LEAD, at: OPENS_AT + 2_000 }
    expect(view(lastShutBlock)).toMatchObject({ opensAt: OPENS_AT })
    expect(view(lastShutBlock)).not.toHaveProperty("open")
  })

  it("opens once the chain's time reaches the window", () => {
    const opening = { seconds: 1_000_044, lead: LEAD, at: OPENS_AT + 300 }
    expect(view(opening)).toMatchObject({ open: true })
    expect(view(opening)).not.toHaveProperty("opensAt")
  })

  it("counts to the block's own time until the lead is measured", () => {
    expect(view({ ...landed, lead: undefined }).opensAt).toBe(OPENS_AT + LEAD * 1000)
  })

  it("counts the wait from when the phone heard the chain's time without the slot grid", () => {
    // 58 s after the phone heard 999_972 s, to the second.
    expect(linkClaimView(shut, landed, undefined, NETWORK, true).opensAt).toBe(1_000_027_000)
  })
})

describe("openLinkClaims", () => {
  it("refuses a paylink that doesn't decode, and claims nothing with no account", async () => {
    const shown = memoryStore<HeldLink | undefined>({
      kind: "paylink",
      id: "bad",
      fragment: "garbage",
    })
    const page = memoryStore({
      config: { network: NETWORK },
      platform: { errors: { report: () => {} } },
    } as never)
    const claims = openLinkClaims({
      shown: shown.readonly,
      page: page.readonly,
      account: memoryStore(undefined).readonly,
      now: () => TIME.at,
      failed: () => ({ code: "unknown" }),
    })
    await expect.poll(() => claims.view.get()?.refused).toBe("unreadable")
    expect(claims.view.get()).toMatchObject({ id: "bad", reading: false, signedIn: false })
    await expect(claims.claim("bad")).rejects.toMatchObject({ code: "invariant" })
    shown.set(undefined)
    expect(claims.view.get()).toBeUndefined()
    claims.close()
  })

  it("refuses an email-locked paylink as emailLocked", async () => {
    const fragment = encodePaylinkInline({
      secret: new Fr(1n),
      paylinkType: "paylinkEmail",
      classId: new Fr(2n),
      chainId: 31337,
      fallbackKeyHash: new Fr(3n),
      rollupVersion: 1,
      escrowTagSecret: Grumpkin.generator,
    })
    const page = memoryStore({
      config: { network: NETWORK },
      platform: { errors: { report: () => {} } },
    } as never)
    const claims = openLinkClaims({
      shown: memoryStore<HeldLink | undefined>({ kind: "paylink", id: "email", fragment }).readonly,
      page: page.readonly,
      account: memoryStore(undefined).readonly,
      now: () => TIME.at,
      failed: () => ({ code: "unknown" }),
    })
    await expect.poll(() => claims.view.get()?.refused).toBe("emailLocked")
    expect(claims.view.get()).toMatchObject({ id: "email", reading: false })
    claims.close()
  })
})
