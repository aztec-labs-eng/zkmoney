/**
 * Dev `/dev/mock/flip-request/<name>[?wait=<s>]`: the flip request screens over a fake client, for screenshots only.
 * A payer's mock opens someone else's request, a requester's mock this wallet's own; a flip lands `wait` seconds
 * after its escrow, heads or tails as the mock says. `new` and `new-failed` set up a request over a fake open, and
 * `games` lists requests this wallet opened, one of them made with an older class. Nothing here reads or writes a
 * chain.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import { encodeRequestInline } from "@obsidion/front-core"
import {
  DRAND_EVMNET_GENESIS,
  flipRequestClassId,
  type FlipRequestClient,
  type FlipRequestLink,
  type FlipStatus,
} from "@obsidion/sdk"
import type { FlipRequestMockName } from "../app/devRoutes"
import { roundAtOrAfter } from "../features/doubler/doubler"
import { flipLandsAt } from "../features/flipRequest/flipRequest"
import type { Session } from "../session/session"
import type { DemoMock } from "./demoMock"
import { DEMO_HANDLE, DEMO_L2_ADDRESS, DEMO_NETWORK_ID } from "./demoFixtures"

const E = 10n ** 18n
const AMOUNT = 20n * E
/** Someone else's account, for a request this wallet pays. */
const OTHER_TAG = "maya"
const OTHER_ADDRESS = `0x${"2b".repeat(32)}`
/** The demo token's address cut to a field, as a request link carries it. */
const LINK_TOKEN = `0x0${"5c".repeat(31)}c`

interface MockDef {
  /** Whose request: this wallet's own, or one it may pay. */
  requester: boolean
  /** Where the flip starts. */
  status: FlipStatus
  /** Whether this wallet escrowed the flip. */
  mine?: boolean
  /** How a flip lands. */
  heads: boolean
  /** This wallet's flip fails after the passkey. */
  fails?: true
}

const FLIP_MOCKS: Record<Exclude<FlipRequestMockName, "new" | "new-failed" | "games">, MockDef> = {
  "offer": { requester: false, status: "open", heads: false },
  "offer-heads": { requester: false, status: "open", heads: true },
  "flip-failed": { requester: false, status: "open", heads: false, fails: true },
  "in-the-air": { requester: false, status: "pending", mine: true, heads: false },
  "settled-tails": { requester: false, status: "tails", mine: true, heads: false },
  "settled-heads": { requester: false, status: "heads", mine: true, heads: true },
  "not-opted-in": { requester: false, status: "unopened", heads: false },
  "watcher": { requester: false, status: "pending", heads: true },
  "opening": { requester: true, status: "unopened", heads: true },
  "waiting": { requester: true, status: "open", heads: true },
  "their-flip": { requester: true, status: "pending", heads: true },
  "their-flip-tails": { requester: true, status: "pending", heads: false },
  "collected": { requester: true, status: "heads", heads: true },
  "nobody-paid": { requester: true, status: "tails", heads: false },
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** How long the mock's passkey prompt, the escrow's proof, and its block's discovery each take, ms. */
const PROMPT_MS = 700
const PROVE_MS = 4_000
const LAND_MS = 3_000
/** A settle proves drand's signature: tens of seconds on a phone. */
const SETTLE_MS = 25_000

/** A fake flip, and the rounds it reveals: an escrow lands as the mock says, `wait` seconds after its block. */
function fakeFlip(def: MockDef, wait: number) {
  const now = () => BigInt(Math.floor(Date.now() / 1000))
  const targetOf = (betTimestamp: bigint) =>
    roundAtOrAfter({ drandGenesis: DRAND_EVMNET_GENESIS }, betTimestamp + BigInt(wait))
  let status = def.status
  let mine = def.mine ?? false
  let stake = status === "open" || status === "unopened" ? 0n : AMOUNT * 2n
  let bet = status === "pending" ? { at: now() - 2n, foundAt: 0 } : undefined
  const client: FlipRequestClient = {
    address: AztecAddress.fromNumberUnsafe(77),
    async state() {
      if (status !== "pending" || !bet) return { status, stake, mine }
      if (Date.now() < bet.foundAt) return { status, stake, mine }
      return {
        status,
        stake,
        mine,
        betBlock: 1,
        betTimestamp: Number(bet.at),
        targetRound: targetOf(bet.at),
      }
    },
    prepare: async () => undefined,
    async flip(options) {
      await sleep(PROMPT_MS)
      if (status !== "open") throw new WalletError("flipRequest.notOptedIn")
      options?.onAuthorized?.()
      await sleep(PROVE_MS)
      if (def.fails) throw new WalletError("unknown", "the escrow reverted")
      const txHash = `0x${"ab".repeat(32)}`
      await options?.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
      status = "pending"
      mine = true
      stake = AMOUNT * 2n
      bet = { at: now(), foundAt: Date.now() + LAND_MS }
      return { txHash }
    },
    async settle() {
      if (status !== "pending" || !bet) throw new WalletError("flipRequest.noFlipPending")
      if (Date.now() < flipLandsAt(targetOf(bet.at)))
        throw new WalletError("flipRequest.roundNotOut", "the flip's round is not out")
      await sleep(SETTLE_MS)
      status = def.heads ? "heads" : "tails"
      return { heads: def.heads, stake }
    },
    sweep: async () => 0n,
  }
  const reveal = async (round: bigint): Promise<boolean> => {
    if (Date.now() < flipLandsAt(round)) throw new WalletError("unknown", "round not published")
    return def.heads
  }
  return { client, reveal }
}

/** A request's link fragment: this wallet's own, or someone else's, offering a flip of `classId`. */
function requestFragment(requester: boolean, requestId: bigint, classId: string, note?: string) {
  return encodeRequestInline({
    requestId: new Fr(requestId).toString(),
    requesterTag: requester ? DEMO_HANDLE : OTHER_TAG,
    requesterAddress: requester ? DEMO_L2_ADDRESS : OTHER_ADDRESS,
    amountAtomic: AMOUNT,
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    tokenAddress: LINK_TOKEN,
    networkId: DEMO_NETWORK_ID,
    note,
    flipClassId: classId,
  })
}

export function flipRequestMock(name: string, query: URLSearchParams): DemoMock | undefined {
  const wait = Math.max(8, Number(query.get("wait") ?? 15))
  if (name === "new" || name === "new-failed") return newFlipRequestMock(name === "new", wait)
  if (name === "games") return gamesMock(wait)
  const def = FLIP_MOCKS[name as keyof typeof FLIP_MOCKS] as MockDef | undefined
  if (!def) return undefined
  const { client, reveal } = fakeFlip(def, wait)
  return {
    connected: false,
    balance: 2_500n * E,
    loaders: { flipRequestClient: () => client, doublerReveal: reveal },
    seed: async () => ({
      flipRequest: requestFragment(
        def.requester,
        1n,
        (await flipRequestClassId()).toString(),
        "Dinner on Friday",
      ),
    }),
  }
}

function newFlipRequestMock(opens: boolean, wait: number): DemoMock {
  const { client, reveal } = fakeFlip(FLIP_MOCKS.waiting, wait)
  return {
    connected: false,
    balance: 2_500n * E,
    loaders: {
      flipRequestClient: () => client,
      doublerReveal: reveal,
      flipRequestMintBase: async () => ({
        requesterTag: DEMO_HANDLE,
        requesterAddress: DEMO_L2_ADDRESS,
        tokenAddress: LINK_TOKEN,
        tokenDecimals: 18,
        tokenSymbol: "DAI",
        networkId: DEMO_NETWORK_ID,
        baseUrl: "https://wallet.staging.zk.money",
      }),
      async flipRequestOpen(_link, options) {
        await sleep(PROVE_MS)
        if (!opens) throw new WalletError("unknown", "open reverted")
        const txHash = `0x${"cd".repeat(32)}`
        await options.onTxHash?.(txHash, { expiresAtMs: Date.now() + 60_000 })
        return { txHash }
      },
    },
    seed: async () => ({}),
  }
}

/** Requests this wallet opened, each in its own state, and one made with an older class. */
const LISTED: { requestId: bigint; def: MockDef; days: number; older?: true }[] = [
  { requestId: 11n, def: FLIP_MOCKS.waiting, days: 0.1 },
  { requestId: 12n, def: FLIP_MOCKS["their-flip"], days: 0.5 },
  { requestId: 13n, def: { requester: true, status: "heads", heads: true }, days: 2 },
  { requestId: 14n, def: { requester: true, status: "tails", heads: false }, days: 4 },
  { requestId: 15n, def: FLIP_MOCKS.waiting, days: 30, older: true },
]

function gamesMock(wait: number): DemoMock {
  const flips = new Map(LISTED.map(({ requestId, def }) => [requestId, fakeFlip(def, wait)]))
  const flipOf = (link: FlipRequestLink) => flips.get(link.requestId.toBigInt()) ?? flips.get(11n)!
  return {
    connected: false,
    balance: 2_500n * E,
    loaders: {
      flipRequestClient: (link) => flipOf(link).client,
      doublerReveal: async (round) => {
        if (Date.now() < flipLandsAt(round)) throw new WalletError("unknown", "round not published")
        return true
      },
    },
    async seed(session: Session) {
      const classId = (await flipRequestClassId()).toString()
      const at = Date.now()
      for (const { requestId, days, older } of LISTED) {
        const recordClass = older ? new Fr(2n).toString() : classId
        const fragment = requestFragment(true, requestId, recordClass)
        await session.flipRequests?.put({
          requestId: new Fr(requestId).toString(),
          fragment,
          url: `https://pay.example/pay/${DEMO_HANDLE}#${fragment}`,
          amountAtomic: AMOUNT.toString(),
          classId: recordClass,
          createdAt: at - days * 86_400_000,
        })
      }
      return {}
    },
  }
}
