/**
 * The session's flip requests: one client per request link, each flip's state as a Query, opening a request for a
 * flip, and each flip that pays this account settled the moment its round is out.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  bestEffort,
  decodeRequestInline,
  type FlipRequests,
  type Operations,
  type Prover,
  type Query,
  type QueryFactory,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import {
  createFlipRequestClient,
  flipRequestClassId,
  openFlipRequest,
  type DoublerDeps,
  type DoublerReadDeps,
  type FlipRequestClient,
  type FlipRequestState,
} from "@obsidion/sdk"
import type { FlipRequestMintBase, PageLoaders } from "../../app/pageChain"
import { fmt } from "../../lib/fmt"
import { doublerAmount } from "../doubler/doubler"
import { sendOptions } from "../doubler/doublerReads"
import { runListedOperation, type OperationHandle } from "../operations/operations"
import { createAndStoreRequestLink, type RequestLinkStore } from "../requests/requestLinkCreation"
import { flipLandsAt, flipLinkOf, type FlipRole } from "./flipRequest"
import copy from "./flipRequest.copy"

/** One read of a request's flip, as this account sees it. */
export interface FlipRequestSnapshot extends FlipRequestState {
  role: FlipRole
  /** When the pending flip's round is out, ms, once its escrow's block is found. */
  landsAt?: number
}

/** What a new flip request asks for, as typed. */
export interface NewFlipRequest {
  amountInput: string
  noteInput: string
}

/** A flip request this account opened: the link to share, and the hash of the batch that opened its flip. */
export interface OpenedFlipRequest {
  url: string
  fragment: string
  txHash: string
}

/** What a flip request send uses of its operation. */
export type FlipRequestOperation = Pick<OperationHandle, "operationId" | "sent">

export interface SessionFlipRequests {
  /** The flip per request fragment, read again while a screen shows it. A read that finds it pending follows it. */
  snapshot: Query<[fragment: string], FlipRequestSnapshot>
  /** The client of a request fragment, built once per session. */
  client(fragment: string): Promise<FlipRequestClient>
  /**
   * Mints a request link that offers a flip and opens the flip under `op`. The request and its record are saved
   * before the batch is sent; the link is shared once the flip is open.
   */
  open(request: NewFlipRequest, op: FlipRequestOperation): Promise<OpenedFlipRequest>
  /** Readies a send: the account's deps and the class, before the passkey prompt needs the click's window. */
  prepare(): void
  /** The class this build opens flips with, which a request this account opened before may predate. */
  classId: Query<[], string>
}

/** How often a shown flip is read again: the other side's flip or settle moves it. */
const FLIP_POLL_MS = 5_000
/** A flip request link's lifetime, as a Receive code's. */
const FLIP_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000

export interface SessionFlipRequestsDeps {
  query: QueryFactory
  read: () => Promise<DoublerReadDeps>
  /** The account's send deps; null for a visitor, who reads flips and plays none. */
  signer: (() => Promise<DoublerDeps>) | null
  /** This account's address, to tell its own requests from those it pays. */
  self: () => string | undefined
  operator: { operations: Operations; prover: Pick<Prover, "runBackground"> } | null
  /** The account's flip requests and request rows; null for a visitor. */
  store: {
    records: FlipRequests
    requests: RequestLinkStore
    mintBase: () => Promise<FlipRequestMintBase>
  } | null
  /** The side a drand round lands on: the doubler's reveal, one Query per round. */
  reveal: Query<[round: string], boolean>
  now: () => number
  seconds: ReadonlyStore<number>
  fakes?: Partial<Pick<PageLoaders, "flipRequestClient" | "flipRequestOpen">>
}

export function sessionFlipRequests({
  query,
  read,
  signer,
  self,
  operator,
  store,
  reveal,
  now,
  seconds,
  fakes,
}: SessionFlipRequestsDeps): SessionFlipRequests {
  const clients = new Map<string, Promise<FlipRequestClient>>()
  /** Flips this account is owed, by fragment, until their round is out. */
  const followed = new Map<string, { round: bigint; at: number; role: FlipRole }>()
  /** Flips already followed: one settle per flip per session. */
  const seen = new Set<string>()
  let stopClock: (() => void) | undefined
  let signed: Promise<DoublerDeps> | undefined
  const signing = () => {
    if (!signer)
      return Promise.reject(new WalletError("wallet.notReady", "a flip needs an account"))
    signed ??= signer()
    signed.catch(() => (signed = undefined))
    return signed
  }
  const classIdOf = async () => (await flipRequestClassId()).toString()

  const client = (fragment: string) => {
    let held = clients.get(fragment)
    if (!held) {
      const link = flipLinkOf(decodeRequestInline(fragment))
      held = fakes?.flipRequestClient
        ? Promise.resolve(fakes.flipRequestClient(link))
        : read().then((d) => createFlipRequestClient(d, link, signer ? signing : undefined))
      held.catch(() => clients.delete(fragment))
      clients.set(fragment, held)
    }
    return held
  }

  /** The settle that pays this account: heads pays the requester, tails refunds the payer, straight home. */
  const collect = async (fragment: string, heads: boolean) => {
    if (!operator) return
    const { operations, prover } = operator
    const stake = (await snapshot(fragment).read()).stake
    await runListedOperation(
      { operations },
      {
        operationId: crypto.randomUUID(),
        flow: "flip-request-settle",
        summary: fmt(heads ? copy.collectSummary : copy.refundSummary, {
          amount: doublerAmount(stake),
        }),
      },
      (op) => prover.runBackground(async () => (await client(fragment)).settle(sendOptions(op))),
    )
    snapshot(fragment).refresh()
  }

  const due = () => {
    const t = now()
    for (const [fragment, f] of followed) {
      if (t < f.at) continue
      followed.delete(fragment)
      const entry = reveal(String(f.round))
      const landed = () => {
        const s = entry.get()
        if (s.status !== "ready") return false
        if (s.value === (f.role === "requester"))
          void bestEffort("unknown", collect(fragment, s.value))
        return true
      }
      if (landed()) continue
      const off = entry.subscribe(() => {
        if (landed()) off()
      })
    }
    if (followed.size === 0) {
      stopClock?.()
      stopClock = undefined
    }
  }

  /** Follows a pending flip this account is owed by one side, to the settle that pays it. */
  const follow = (fragment: string, s: FlipRequestSnapshot) => {
    if (
      !operator ||
      s.status !== "pending" ||
      s.landsAt === undefined ||
      s.targetRound === undefined
    )
      return
    if (s.role === "payer" && !s.mine) return
    if (seen.has(fragment)) return
    seen.add(fragment)
    followed.set(fragment, { round: s.targetRound, at: s.landsAt, role: s.role })
    stopClock ??= seconds.subscribe(due)
    due()
  }

  const snapshot = query<[fragment: string], FlipRequestSnapshot>("flipRequest", {
    load: async (fragment) => {
      const packet = decodeRequestInline(fragment)
      const state = await (await client(fragment)).state()
      const role: FlipRole =
        packet.requesterAddress?.toLowerCase() === self()?.toLowerCase() ? "requester" : "payer"
      const read: FlipRequestSnapshot = {
        ...state,
        role,
        ...(state.targetRound !== undefined && { landsAt: flipLandsAt(state.targetRound) }),
      }
      follow(fragment, read)
      return read
    },
    poll: FLIP_POLL_MS,
  })

  return {
    snapshot,
    client,
    prepare() {
      if (!signer) return
      void bestEffort("unknown", signing())
      void bestEffort("unknown", classIdOf())
    },
    async open({ amountInput, noteInput }, op) {
      if (!store) throw new WalletError("wallet.notReady", "a visitor opens no flip request")
      const [base, classId] = await Promise.all([store.mintBase(), classIdOf()])
      const minted = await createAndStoreRequestLink(
        {
          ...base,
          requestId: Fr.random().toString(),
          amountInput,
          noteInput,
          durationMs: FLIP_REQUEST_TTL_MS,
          now: now(),
          flipClassId: classId,
        },
        store.requests,
        async () => undefined,
      )
      const fragment = minted.url.slice(minted.url.indexOf("#") + 1)
      const packet = decodeRequestInline(fragment)
      await store.records.put({
        requestId: packet.requestId,
        fragment,
        url: minted.url,
        amountAtomic: packet.amountAtomic.toString(),
        classId,
        operationId: op.operationId,
        createdAt: now(),
      })
      const link = flipLinkOf(packet)
      const options = sendOptions(op)
      const { txHash } = fakes?.flipRequestOpen
        ? await fakes.flipRequestOpen(link, options)
        : await openFlipRequest(await signing(), link, options)
      return { url: minted.url, fragment, txHash }
    },
    classId: query<[], string>("flipRequestClassId", { load: classIdOf }),
  }
}
