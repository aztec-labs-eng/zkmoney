/**
 * The session's red envelopes: one client per link, each envelope's state as a polled Query, opening new envelopes,
 * and this account's claim followed to its drand round, where it settles in the background until its share is read.
 */
import {
  bestEffort,
  redEnvelopeRecord,
  type Query,
  type QueryFactory,
  type ReadonlyStore,
  type RedEnvelopePayload,
  type RedEnvelopes,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import {
  createRedEnvelope,
  createRedEnvelopeClient,
  decodeRedEnvelopeInline,
  encodeRedEnvelopeInline,
  redEnvelopeClassId,
  type CreatedRedEnvelope,
  type DoublerDeps,
  type DoublerReadDeps,
  type RedEnvelopeClient,
  type RedEnvelopeParams,
  type RedEnvelopeSendOptions,
  type RedEnvelopeView,
} from "@obsidion/sdk"
import type { PageLoaders } from "../../app/pageChain"
import { fmt } from "../../lib/fmt"
import type { Session } from "../../session/session"
import {
  runBackgroundOperation,
  runListedOperation,
  type OperationHandle,
} from "../operations/operations"
import { claimRound, envelopeAmount, roundAt } from "./redEnvelope"
import copy from "./redEnvelope.copy"

/** An envelope this account opened, with the hash of the batch that opened it. */
export type OpenedRedEnvelope = CreatedRedEnvelope & { txHash: string }

/** What an envelope send uses of its operation. */
export type RedEnvelopeOperation = Pick<OperationHandle, "operationId" | "sent" | "transfer">

/** A send's hand-back to its operation: the id, and the hash saved before the node takes the tx. */
export const sendOptions = (
  op: Pick<OperationHandle, "operationId" | "sent">,
): RedEnvelopeSendOptions => ({
  operationId: op.operationId,
  onTxHash: (txHash) => op.sent(txHash),
})

/** How often a shown envelope is read again: other claims and settles move it. */
const ENVELOPE_POLL_MS = 6_000
/** A failed settle waits this long, doubling to a minute: another wallet's settle may have moved the envelope. */
const SETTLE_RETRY_MS = 5_000
const SETTLE_RETRY_MAX_MS = 60_000

/** What this account's envelope operations run on: null for a visitor. */
export interface RedEnvelopeOperator {
  /** The operations and the page prover the sends run on. */
  session: Pick<Session, "operations" | "page">
  /** The row's network and token, as the account's sends file them. */
  rowBase(): Promise<Pick<RedEnvelopePayload, "networkId" | "token">>
}

export interface SessionRedEnvelopeDeps {
  query: QueryFactory
  /** What reading an envelope takes; a visitor has it too. */
  read: () => Promise<DoublerReadDeps>
  /** The account's send deps; null for a visitor, who reads envelopes and opens none. */
  signer: (() => Promise<DoublerDeps>) | null
  operator: RedEnvelopeOperator | null
  envelopes: RedEnvelopes | null
  /** The page's wall time, ms. */
  now: () => number
  /** The page's seconds clock: a followed claim's round is out when it passes the round's time. */
  seconds: ReadonlyStore<number>
  fakes?: Partial<Pick<PageLoaders, "redEnvelopeClient" | "redEnvelopeOpen" | "redEnvelopeClassId">>
}

export interface SessionRedEnvelope {
  /** The envelope per full link fragment, read again while a screen or a followed claim shows it. */
  snapshot: Query<[fragment: string], RedEnvelopeView>
  /** The client of a full link fragment, built once per session. */
  client(fragment: string): Promise<RedEnvelopeClient>
  /**
   * Opens a new envelope from the account's balance under `op`. Its record and its row are saved before the batch is
   * sent, once the envelope's link is drawn.
   */
  open(terms: RedEnvelopeParams, op: RedEnvelopeOperation): Promise<OpenedRedEnvelope>
  /** What an envelope operation's row shows; refused for a visitor. */
  payload(fragment: string, amount: bigint): Promise<RedEnvelopePayload>
  /**
   * Follows this account's claim in `fragment` until its share is read, whether or not a screen still shows it. Once
   * the round that decides it is out, a settle proves on the background reservation; one that fails, as when another
   * wallet's settle moved the envelope first, is tried again after a backoff. A share another wallet's settle paid to
   * this wallet's claim address is moved home. Either way the share files its row.
   */
  follow(fragment: string): void
  /** The class this build opens envelopes with, which an envelope this account opened before may predate. */
  classId: Query<[], string>
}

interface Following {
  /** A settle or a sweep runs. */
  busy: boolean
  failures: number
  /** No settle starts before this, ms. */
  retryAt: number
  stop: () => void
}

export function sessionRedEnvelope({
  query,
  read,
  signer,
  operator,
  envelopes,
  now,
  seconds,
  fakes,
}: SessionRedEnvelopeDeps): SessionRedEnvelope {
  const clients = new Map<string, Promise<RedEnvelopeClient>>()
  const followed = new Map<string, Following>()
  /** Envelopes whose share this page moved home or saw paid home: never twice. */
  const home = new Set<string>()
  const signed = () => {
    if (!signer) throw new WalletError("wallet.notReady", "opening an envelope needs an account")
    return signer()
  }
  const operating = () => {
    if (!operator)
      throw new WalletError("wallet.notReady", "a visitor runs no red envelope operation")
    return operator
  }
  const client = (fragment: string) => {
    let held = clients.get(fragment)
    if (!held) {
      const link = decodeRedEnvelopeInline(fragment)
      held = fakes?.redEnvelopeClient
        ? Promise.resolve(fakes.redEnvelopeClient(link))
        : read().then((d) => createRedEnvelopeClient(d, link, signer ?? undefined))
      // A failed build is built again on the next read.
      held.catch(() => clients.delete(fragment))
      clients.set(fragment, held)
    }
    return held
  }
  const payload: SessionRedEnvelope["payload"] = async (fragment, amount) => ({
    ...(await operating().rowBase()),
    amountAtomic: amount.toString(),
    envelope: fragment,
  })
  const snapshot = query<[fragment: string], RedEnvelopeView>("redEnvelope", {
    load: async (fragment) => (await client(fragment)).read(),
    poll: ENVELOPE_POLL_MS,
    stale: ENVELOPE_POLL_MS,
  })
  /** The share's row: one per tx that moved it home, filed once the amount is on chain. */
  const fileShare = async (fragment: string, amount: bigint, txHash: string) => {
    if (amount === 0n) return
    await runListedOperation(
      operating().session,
      {
        operationId: `red-envelope-share:${txHash}`,
        flow: "red-envelope-share",
        summary: fmt(copy.shareSummary, { amount: envelopeAmount(amount) }),
        kind: "red-envelope-share",
        payload: await payload(fragment, amount),
      },
      (op) => op.sent(txHash),
    )
  }
  /** One settle of the waiting claims; true once it paid this wallet's own. */
  const settle = async (fragment: string): Promise<boolean> => {
    const result = await runBackgroundOperation(
      operating().session,
      {
        operationId: crypto.randomUUID(),
        flow: "red-envelope-settle",
        summary: copy.settleSummary,
      },
      async (op) => (await client(fragment)).settle(sendOptions(op)),
    )
    if (result.mine === undefined) return false
    home.add(fragment)
    await bestEffort("unknown", fileShare(fragment, result.mine, result.txHash))
    return true
  }
  /** Moves a share another wallet's settle left on this wallet's claim address home. */
  const sweep = async (fragment: string) => {
    let txHash: string | undefined
    const moved = await runBackgroundOperation(
      operating().session,
      { operationId: crypto.randomUUID(), flow: "red-envelope-sweep", summary: copy.sweepSummary },
      async (op) =>
        (
          await client(fragment)
        ).sweep({
          operationId: op.operationId,
          onTxHash: async (hash) => {
            txHash = hash
            await op.sent(hash)
          },
        }),
    )
    home.add(fragment)
    if (moved > 0n && txHash) await fileShare(fragment, moved, txHash)
  }
  return {
    snapshot,
    client,
    payload,
    open: async (terms, op) => {
      const options = sendOptions(op)
      const keep = async (created: CreatedRedEnvelope) => {
        if (!envelopes) throw new WalletError("wallet.notReady", "a visitor keeps no envelopes")
        await envelopes.put(redEnvelopeRecord(created, terms, now(), op.operationId))
        const row = await payload(encodeRedEnvelopeInline(created.link), terms.total)
        await op.transfer({ kind: "red-envelope-open", payload: row })
      }
      if (fakes?.redEnvelopeOpen) return fakes.redEnvelopeOpen(terms, keep, options)
      return createRedEnvelope(await signed(), terms, keep, options)
    },
    follow(fragment) {
      if (!operator || followed.has(fragment) || home.has(fragment)) return
      const entry = snapshot(fragment)
      const f: Following = { busy: false, failures: 0, retryAt: 0, stop: () => {} }
      followed.set(fragment, f)
      const run = (work: Promise<boolean>) => {
        f.busy = true
        void bestEffort("unknown", work).then((done) => {
          f.busy = false
          if (done === undefined) {
            f.failures++
            f.retryAt =
              now() + Math.min(SETTLE_RETRY_MAX_MS, SETTLE_RETRY_MS * 2 ** (f.failures - 1))
          } else f.failures = 0
          if (done) f.stop()
          entry.refresh()
        })
      }
      const check = () => {
        const s = entry.get()
        if (s.status !== "ready" || f.busy || now() < f.retryAt) return
        const { mine, config } = s.value
        if (mine?.status === "opened") {
          if (mine.amount === 0n || home.has(fragment)) return f.stop()
          return run(sweep(fragment).then(() => true))
        }
        const round = claimRound(s.value)
        if (round === undefined || now() < roundAt(config, round)) return
        run(settle(fragment))
      }
      const offs = [entry.subscribe(check), seconds.subscribe(check)]
      f.stop = () => {
        offs.forEach((off) => off())
        followed.delete(fragment)
      }
      check()
    },
    classId: query<[], string>("redEnvelopeClassId", {
      load: fakes?.redEnvelopeClassId ?? (async () => (await redEnvelopeClassId()).toString()),
    }),
  }
}
