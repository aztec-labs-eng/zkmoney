/**
 * Dev `/dev/mock/envelope/<name>[?wait=<s>]`: the red envelope screen over a fake client, for screenshots only. Each
 * mock starts the envelope where its name says; a claim this wallet sends lands, and its drand round comes `wait`
 * seconds later, when a settle splits it with the contract's own rule. `/dev/mock/envelope-new/<name>[?wait=<s>]` is
 * the Games page: `list` lists the envelopes this wallet sent, one of them made with an older class, `empty` lists
 * none, and `new` and `failed` set up a new envelope over a fake open. Nothing here reads or writes a chain.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import {
  bytesToBase64Url,
  DRAND_EVMNET_GENESIS,
  encodeLinkFragment,
  encodeRedEnvelopeInline,
  LinkKind,
  roundAtOrAfter,
  SETTLE_BATCH,
  SHARE_UNIT,
  splitShare,
  type MyClaim,
  type OpenedShare,
  type PendingClaim,
  type RedEnvelopeClient,
  type RedEnvelopeConfig,
  type RedEnvelopeState,
} from "@obsidion/sdk"
import type { WebWalletConfig } from "../config/env"
import type { EnvelopeMockName, EnvelopeNewMockName } from "../app/devRoutes"
import { roundAt } from "../features/redEnvelope/redEnvelope"
import type { Session } from "../session/session"
import type { DemoMock } from "./demoMock"
import { DEMO_L2_ADDRESS, DEMO_NETWORK_ID, DEMO_L2_TOKEN } from "./demoFixtures"

const E = 10n ** 18n
const SHARES = 8
/** $8.88, the lucky total. */
const TOTAL = 888n * SHARE_UNIT
const MESSAGE = "恭喜发财! Best wishes for the year ahead"
/** The mock's own class, as the Games list compares each envelope's against it, and an older one. */
const classIdOf = (older = false) => new Fr(older ? 4n : 5n).toString()

interface MockDef {
  /** Shares other link holders opened before this wallet looks. */
  taken: number
  /** Hours to the deadline; negative is past it. */
  hoursLeft: number
  /**
   * This wallet's claim: one waiting for a round `roundIn` seconds away, one opened among the taken shares, or one that
   * came after the last share.
   */
  mine?: "pending" | "opened" | "late"
  /** This wallet's share is the biggest the split allows. */
  lucky?: boolean
  /** Seconds to a waiting claim's round, negative once it is out; the page's `wait` when unset. */
  roundIn?: number
  /** This wallet sent the envelope. */
  fromMe?: true
  /** The unclaimed rest went back. */
  refunded?: true
  /** A claim this wallet sends fails. */
  claimFails?: true
  /** Seconds until the envelope's open lands: reads refuse with `redEnvelope.notOpenYet` until then. */
  landsIn?: number
  /** Every read fails with an error the catalog has no words for. */
  readFails?: true
}

export const ENVELOPE_MOCKS: Record<EnvelopeMockName, MockDef> = {
  "closed": { taken: 3, hoursLeft: 20 },
  "visitor": { taken: 3, hoursLeft: 20 },
  "opening": { taken: 3, hoursLeft: 20, mine: "pending", roundIn: 600 },
  "reveal": { taken: 3, hoursLeft: 20, mine: "pending", lucky: true, roundIn: -3 },
  "best": { taken: 4, hoursLeft: 20, mine: "opened", lucky: true },
  "opened": { taken: 4, hoursLeft: 20, mine: "opened" },
  "too-late": { taken: SHARES, hoursLeft: 20 },
  "came-late": { taken: SHARES, hoursLeft: 20, mine: "late" },
  "expired": { taken: 5, hoursLeft: -1 },
  "expired-waiting": { taken: 5, hoursLeft: -0.05 },
  "refunded": { taken: 5, hoursLeft: -2, refunded: true },
  "sender": { taken: 5, hoursLeft: 20, fromMe: true },
  "sender-expired": { taken: 5, hoursLeft: -1, fromMe: true },
  "group": { taken: SHARES, hoursLeft: 20, mine: "opened" },
  "claim-failed": { taken: 3, hoursLeft: 20, claimFails: true },
  "on-its-way": { taken: 0, hoursLeft: 20, landsIn: 20 },
  "read-failed": { taken: 3, hoursLeft: 20, readFails: true },
}

/** The draws the other claims settle with, in turn; each becomes a share through the contract's split. */
const DRAWS = [59n, 149n, 94n, 130n, 40n, 77n, 300n, 18n]
/** An unlucky draw: a small share. */
const LOW_DRAW = 41n

/** The draw that gives the biggest share the split allows: twice the average left, or what leaves a cent each. */
function luckyDraw(remaining: bigint, sharesLeft: number): bigint {
  const units = remaining / SHARE_UNIT
  const left = BigInt(sharesLeft)
  const doubleAverage = (2n * units) / left
  const roomAfter = units - (left - 1n)
  return (doubleAverage < roomAfter ? doubleAverage : roomAfter) - 1n
}

/** The mock's link, which the dev route opens. */
function mockEnvelopeFragment(config: Pick<WebWalletConfig, "l1ChainId">): string {
  return encodeRedEnvelopeInline({
    secret: new Fr(1n),
    classId: new Fr(5n),
    chainId: config.l1ChainId,
    rollupVersion: 1,
    seed: Uint8Array.from({ length: 16 }, (_, i) => i * 5),
  })
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** How long a claim's proof, its block's discovery, and a settle's drand proof each take, ms. */
const PROVE_MS = 3_000
const LAND_MS = 2_000
const SETTLE_MS = 4_000
/** The mock rollup's slot, s. */
const SLOT_S = 12

type Claim = PendingClaim & { foundAt: number }

/** A fake envelope: other holders' shares already opened as the mock says, and this wallet's claim split on settle. */
function fakeEnvelope(def: MockDef, wait: number): RedEnvelopeClient {
  const nowS = () => BigInt(Math.floor(Date.now() / 1000))
  const config: RedEnvelopeConfig = {
    token: AztecAddress.ZERO,
    sender: def.fromMe ? AztecAddress.fromStringUnsafe(DEMO_L2_ADDRESS) : AztecAddress.ZERO,
    total: TOTAL,
    shares: SHARES,
    unit: SHARE_UNIT,
    expiresAt: nowS() + BigInt(Math.round(def.hoursLeft * 3600)),
    drandGenesis: DRAND_EVMNET_GENESIS,
    settleDelay: BigInt(wait),
    message: MESSAGE,
  }
  let state: RedEnvelopeState = {
    remaining: TOTAL,
    sharesLeft: SHARES,
    settled: 0,
    best: 0n,
    refunded: 0n,
  }
  const opened: OpenedShare[] = []
  let pending: Claim[] = []
  let draws = 0
  /** Settles one claim with the contract's split; this wallet's takes the mock's draw. */
  const settleOne = (mine: boolean): bigint => {
    const draw = mine
      ? def.lucky
        ? luckyDraw(state.remaining, state.sharesLeft)
        : LOW_DRAW
      : DRAWS[draws++ % DRAWS.length]!
    const amount = splitShare(state.remaining, state.sharesLeft, SHARE_UNIT, draw)
    opened.push({ seq: state.settled, amount, mine })
    state = {
      ...state,
      remaining: state.remaining - amount,
      sharesLeft: Math.max(0, state.sharesLeft - 1),
      settled: state.settled + 1,
      best: amount > state.best ? amount : state.best,
    }
    return amount
  }
  // The group of eight holds this wallet's share fourth.
  for (let i = 0; i < def.taken; i++)
    settleOne(def.mine === "opened" && i === (def.taken === SHARES ? 3 : def.taken - 1))
  if (def.mine === "late") settleOne(true)
  if (def.refunded) state = { ...state, refunded: state.remaining, remaining: 0n }
  /** A claim of this wallet's in a block stamped `blockTime`, s, found from `foundAt`, ms. */
  const place = (blockTime: bigint, foundAt: number) =>
    pending.push({
      mine: true,
      block: 1,
      targetRound: roundAtOrAfter(config.drandGenesis, blockTime + config.settleDelay),
      foundAt,
    })
  if (def.mine === "pending") place(nowS() + BigInt(def.roundIn ?? wait) - config.settleDelay, 0)
  const shown = (): PendingClaim[] =>
    pending.map(({ foundAt, ...c }) => (Date.now() >= foundAt ? c : { mine: c.mine }))
  const nextRound = () => {
    const batch = shown().slice(0, SETTLE_BATCH)
    if (batch.length === 0 || batch.some((c) => c.targetRound === undefined)) return undefined
    return batch.reduce((max, c) => (c.targetRound! > max ? c.targetRound! : max), 0n)
  }
  const myClaim = (): MyClaim | undefined => {
    const share = opened.find((s) => s.mine)
    if (share) return { status: "opened", amount: share.amount, seq: share.seq }
    const claim = shown().find((c) => c.mine)
    if (!claim) return undefined
    return claim.targetRound === undefined
      ? { status: "pending" }
      : { status: "pending", targetRound: claim.targetRound }
  }
  const landsAt = Date.now() + (def.landsIn ?? 0) * 1000
  return {
    read: async () => {
      if (def.readFails) throw new WalletError("invariant", "mock read failure")
      if (Date.now() < landsAt) throw new WalletError("redEnvelope.notOpenYet", "mock envelope")
      const round = nextRound()
      const mine = myClaim()
      return {
        config,
        state,
        opened: [...opened],
        pending: shown(),
        ...(round !== undefined && { nextRound: round }),
        ...(mine && { mine }),
        fromMe: def.fromMe === true,
      }
    },
    async claim(options) {
      await sleep(PROVE_MS)
      if (def.claimFails) throw new WalletError("tx.failed", "claim reverted")
      const txHash = `0x${"ab".repeat(32)}`
      await options?.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
      // Every block in a slot carries the slot's start.
      place(nowS() - (nowS() % BigInt(SLOT_S)), Date.now() + LAND_MS)
      return { txHash }
    },
    async settle(options) {
      const round = nextRound()
      if (round === undefined || Date.now() < roundAt(config, round))
        throw new WalletError("unknown", "the claims' round is not out")
      await sleep(SETTLE_MS)
      const batch = pending.slice(0, SETTLE_BATCH)
      pending = pending.slice(SETTLE_BATCH)
      let mine: bigint | undefined
      for (const claim of batch) {
        const amount = settleOne(claim.mine)
        if (claim.mine) mine = amount
      }
      const txHash = `0x${"cd".repeat(32)}`
      await options?.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
      return { txHash, ...(mine !== undefined && { mine }) }
    },
    async refund(options) {
      await sleep(PROVE_MS)
      const amount = state.remaining
      state = { ...state, refunded: amount, remaining: 0n }
      const txHash = `0x${"ef".repeat(32)}`
      await options?.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
      return { txHash, amount }
    },
    sweep: async () => 0n,
  }
}

/** The demo network's token, with no chain to read it from. */
const rowBase = async () => ({
  networkId: DEMO_NETWORK_ID,
  token: {
    address: DEMO_L2_TOKEN,
    name: "DAI",
    symbol: "DAI",
    decimals: 18,
    logo: "",
    price: 1,
    amount: 0,
  },
})

export function envelopeMock(name: string, query: URLSearchParams): DemoMock | undefined {
  const def = ENVELOPE_MOCKS[name as EnvelopeMockName] as MockDef | undefined
  if (!def) return undefined
  const wait = Math.max(3, Number(query.get("wait") ?? 12))
  const client = fakeEnvelope(def, wait)
  return {
    connected: false,
    loaders: {
      redEnvelopeClient: () => client,
      redEnvelopeClassId: async () => classIdOf(),
      redEnvelopeRowBase: rowBase,
    },
    seed: async (session) => ({ envelope: mockEnvelopeFragment(session.page.config) }),
  }
}

/** The list's records: two this build opens, an hour and a week old, and one of an older class. */
async function seedEnvelopes(session: Session, config: Pick<WebWalletConfig, "l1ChainId">) {
  const now = Date.now()
  const envelopes = [
    { n: 1, total: TOTAL, shares: SHARES, classId: classIdOf(), createdAt: now - 3_600_000 },
    { n: 2, total: 20n * E, shares: 5, classId: classIdOf(), createdAt: now - 7 * 86_400_000 },
    { n: 3, total: 6n * E, shares: 3, classId: classIdOf(true), createdAt: now - 30 * 86_400_000 },
  ]
  for (const { n, total, shares, classId, createdAt } of envelopes)
    await session.redEnvelopes?.put({
      envelope: AztecAddress.fromNumberUnsafe(n).toString(),
      seed: bytesToBase64Url(Uint8Array.from({ length: 16 }, (_, i) => i * n)),
      classId,
      chainId: config.l1ChainId,
      rollupVersion: 1,
      total: total.toString(),
      shares,
      createdAt,
    })
}

interface NewDef {
  /** Whether a new envelope opens or fails. */
  opens: boolean
  /** The page lists envelopes this wallet sent. */
  listed: boolean
}

const NEW_DEFS: Record<EnvelopeNewMockName, NewDef> = {
  new: { opens: true, listed: false },
  failed: { opens: false, listed: false },
  list: { opens: true, listed: true },
  empty: { opens: true, listed: false },
}

export function envelopeNewMock(name: string, query: URLSearchParams): DemoMock | undefined {
  const def = NEW_DEFS[name as EnvelopeNewMockName] as NewDef | undefined
  if (!def) return undefined
  const wait = Math.max(1, Number(query.get("wait") ?? 4))
  const client = fakeEnvelope({ taken: 0, hoursLeft: 24, fromMe: true }, 12)
  return {
    connected: false,
    balance: 2_500n * E,
    loaders: {
      redEnvelopeRowBase: rowBase,
      redEnvelopeClient: () => client,
      redEnvelopeClassId: async () => classIdOf(),
      async redEnvelopeOpen(_terms, save, options) {
        const seed = Uint8Array.from({ length: 16 }, (_, i) => i * 13)
        const created = {
          link: { secret: new Fr(6n), classId: new Fr(5n), chainId: 1, rollupVersion: 1, seed },
          envelope: AztecAddress.fromNumberUnsafe(6),
          shortFragment: encodeLinkFragment(LinkKind.RedEnvelope, seed),
        }
        await save(created)
        await sleep(wait * 1_000)
        if (!def.opens) throw new WalletError("unknown", "open reverted")
        const txHash = `0x${"cd".repeat(32)}`
        await options.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
        return { ...created, txHash }
      },
    },
    async seed(session) {
      if (def.listed) await seedEnvelopes(session, session.page.config)
      return {}
    },
  }
}
