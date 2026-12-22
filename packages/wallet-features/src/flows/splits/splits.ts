/**
 * The account's split bills. A split is one link record under a key the master secret derives from
 * the split's index, and one outgoing request per share. Saving one publishes it in one sponsored tx
 * with no passkey, which also tells each tagged payer of their share; each change to a share's state
 * publishes its next version, so every payer holding the link sees who has paid. A new device counts
 * the splits back up from the chain.
 */
import { hexToBytes, type Hex } from "viem"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  encodeSplit,
  loadRecords,
  readSplit,
  signerKitOf,
  sipaDeploymentTag,
  splitLinkKey,
  splitShareRequestId,
  splitShareRows,
  splitWithRequestStates,
  task,
  type FoundSplit,
  type Page,
  type PaymentRequest,
  type QueryFactory,
  type Requests,
  type Session,
  type Split,
  type SplitPayer,
  type SplitRecord,
  type Splits,
  type Task,
  type Write,
} from "@obsidion/front-core/headless"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import {
  bundledLinkLocator,
  fillerPost,
  linkAnnounceInteractions,
  linkRecordPayloads,
  LinkKind,
  MAX_SPONSORED_CALLS,
  NOTICEBOARD_POSTS_PER_CALL,
  noticeboardPostInteractions,
  type LinkKey,
} from "@obsidion/sdk"
import { flowCancelled } from "../../operations/flowCancelled"
import {
  runBegunOperation,
  type BegunOptions,
  type OperationInput,
} from "../../operations/operations"
import { CODE_ADDRESS_MAX_AGE_MS } from "../../receive/receiveCode"
import { fmt } from "../../fmt"
import copy from "../../splits/splits.copy"
import { payAmount } from "../requests/payMethods"
import { verifyTag } from "../contacts/registryResolution"
import type { SipaAddresses } from "../deposit/sipaAddresses"
import { payDetailsRef, type PayDetailsSession } from "../payDetails/payDetails"
import { openPosts, type PostSession } from "../contacts/requestPosts"
import { giftVouchers, voucherSponsor } from "../requests/requestVouchers"
import { beginPublish, BY_TASK, sendSponsored } from "../operations/sponsoredSend"
import { shortSplitUrl } from "../shortLinks"

/** What the split flows read of the session. */
export type SplitSession = PayDetailsSession &
  PostSession &
  Pick<Session, "token" | "network" | "sipaDeposits"> & {
    page: Page
    splits: Splits | null
    requests: Requests
    sipaAddresses: SipaAddresses | null
  }

type SignerKit = Awaited<ReturnType<typeof signerKitOf>>

/** A new split as its screen settles it: every amount in the account token's base units. */
export interface NewSplit {
  note: string
  /** The name the requester goes by on the split's list; unset lists their tag. */
  myName?: string
  mineAtomic: bigint
  shares: readonly { payer: SplitPayer; amountAtomic: bigint }[]
  /** The pay methods the split shows; none shows no other ways to pay. */
  ways: readonly number[]
}

export interface CreatedSplit {
  index: number
  /** The link every payer opens. */
  url: string
}

/** Every chain read of the split indexes stops after this many, so a pass has a fixed budget. */
const MAX_SPLIT_SCAN = 64

const storeOf = (session: Pick<SplitSession, "splits">): Splits => {
  if (!session.splits) throw new WalletError("wallet.notReady", "a visitor has no splits")
  return session.splits
}

async function keyAt(session: Pick<SplitSession, "auth">, index: number): Promise<LinkKey> {
  const secret = await session.auth.getSecretKey()
  if (!secret) throw new WalletError("wallet.notReady", "no master secret")
  return splitLinkKey(secret, index)
}

/** The split's link: the seed under its key, as the payer's page reads it. */
export async function splitUrl(session: SplitSession, index: number): Promise<string> {
  const { seed } = await keyAt(session, index)
  return shortSplitUrl(session.page.platform.links, seed, session.network)
}

/**
 * A split version's publish, as the bell lists it: the first creates its link, a later one updates
 * it or, for a cancelled split, cancels it.
 */
const publishing = (operationId: string, split: Split, flow: "split" | "split-update") =>
  ({
    operationId,
    flow: split.cancelled ? "split-cancel" : flow,
    summary: fmt(copy.summary, {
      total: payAmount(
        split.token.decimals,
        split.shares.reduce((sum, s) => sum + s.amountAtomic, split.mineAtomic),
      ),
    }),
  } as const)

/** A saved version of a split, and the Operation that publishes it. */
interface Saved {
  index: number
  key: LinkKey
  version: number
  split: Split
  operationId: string
  /** The chain holds no version yet, so the payers have heard nothing. */
  first: boolean
}

/** A sponsored tx that follows a split's record: posts to tagged payers, or vouchers for the rest. */
export interface FollowUp {
  operationId: string
  kind: "posts" | "vouchers"
  shares: readonly number[]
}

/** Every tx that can follow split `index`'s record. The ids stay the same, so a failed one runs again. */
function followUps(split: Split, index: number): FollowUp[] {
  const shares = [...split.shares.keys()]
  const tagged = shares.filter((share) => "tag" in split.shares[share]!.payer)
  const others = split.payDetails?.methods.length
    ? shares.filter((share) => !tagged.includes(share))
    : []
  const txs: FollowUp[] = []
  if (tagged.length)
    txs.push({ operationId: `split-shares_${index}`, kind: "posts", shares: tagged })
  for (let at = 0; at < others.length; at += MAX_SPONSORED_CALLS)
    txs.push({
      operationId: `split-vouchers_${index}_${at / MAX_SPONSORED_CALLS}`,
      kind: "vouchers",
      shares: others.slice(at, at + MAX_SPONSORED_CALLS),
    })
  return txs
}

/**
 * How split `index` first goes out: the tagged shares whose posts fit in the tx of its record, which
 * takes `recordCalls` calls, and the txs that follow it.
 */
export function planFirstPublish(
  split: Split,
  index: number,
  recordCalls: number,
): { posts: readonly number[]; after: readonly FollowUp[] } {
  const after = followUps(split, index)
  const posts = after.find((tx) => tx.kind === "posts")?.shares ?? []
  const postCalls = Math.ceil(posts.length / NOTICEBOARD_POSTS_PER_CALL)
  return recordCalls + postCalls <= MAX_SPONSORED_CALLS
    ? { posts, after: after.filter((tx) => tx.kind !== "posts") }
    : { posts: [], after }
}

/** The calls that tell the payers of tagged `shares`, in 8 posts or 16 so nobody can count them. */
async function shareCalls(
  session: SplitSession,
  kit: SignerKit,
  { key, split }: Pick<Saved, "key" | "split">,
  shares: readonly number[],
): Promise<ContractFunctionInteraction[]> {
  if (shares.length === 0) return []
  const posts = await openPosts(session, kit)
  const padded = Math.ceil(shares.length / NOTICEBOARD_POSTS_PER_CALL) * NOTICEBOARD_POSTS_PER_CALL
  return noticeboardPostInteractions(
    kit.wallet,
    kit.contractService,
    await Promise.all(
      Array.from({ length: padded }, async (_, i) => {
        const share = shares[i]
        const payer = share === undefined ? undefined : split.shares[share]!.payer
        if (share === undefined || !payer || !("tag" in payer)) return fillerPost()
        const found = await verifyTag(session.page, payer.tag)
        // A tag that lost its account since the split was saved has nobody to tell.
        if (!found) return fillerPost()
        return posts.to(found.l2Address, { type: "splitShare", splitSeed: key.seed, share })
      }),
    ),
  )
}

/** A follow-up's Operation: the bell lists requests to people, and never lists vouchers. */
const following = (
  { operationId, kind, shares }: FollowUp,
  split: Split,
  options?: BegunOptions,
): OperationInput & BegunOptions => ({
  operationId,
  flow: kind === "posts" ? "request" : "split-update",
  summary: fmt(copy.sharesSummary, {
    total: payAmount(
      split.token.decimals,
      shares.reduce((sum, share) => sum + split.shares[share]!.amountAtomic, 0n),
    ),
    count: shares.length,
  }),
  ...((options?.background || kind === "vouchers") && { background: true }),
})

/** Sends a follow-up whose Operation has begun. `splitsPublish` sends a failed one again. */
function sendFollowUp(
  session: SplitSession,
  kit: SignerKit,
  saved: Pick<Saved, "key" | "split">,
  tx: FollowUp,
  options?: BegunOptions,
): Promise<void> {
  const { background = false } = following(tx, saved.split, options)
  return runBegunOperation(
    session,
    flowCancelled(session.page.platform),
    tx.operationId,
    async (op) => {
      const deps = { session, ...kit }
      if (tx.kind === "posts")
        return sendSponsored(deps, await shareCalls(session, kit, saved, tx.shares), op)
      const voucher = await voucherSponsor(session.page, kit)
      if (!voucher) return
      const ids = tx.shares.map((share) => splitShareRequestId(saved.key.seed, share))
      const { calls, scopes } = await giftVouchers(deps, voucher, ids)
      await sendSponsored(deps, calls, op, scopes)
    },
    { background },
  )
}

/**
 * Publishes a saved version of a split as the Operation its save began, `background` when a Task
 * began it. The first one also tells the tagged payers of their shares. Resolves once it is sent, and
 * throws when it fails: `splitsPublish` publishes a failed one again.
 *
 * The follow-ups begin in the write that saves the record's hash, so a tab that closes before they
 * go out leaves them failed, for `splitsPublish` to send. They wait for the record to land, because
 * a payer's wallet drops a share whose split it can't read.
 */
async function publish(
  session: SplitSession,
  kit: SignerKit,
  saved: Saved,
  options?: BegunOptions,
): Promise<void> {
  const { index, key, version, split, operationId, first } = saved
  const { operations, page, db } = session
  const payloads = linkRecordPayloads({ version, bytes: encodeSplit(split) })
  const plan =
    first && !split.cancelled
      ? planFirstPublish(split, index, payloads.length)
      : { posts: [], after: [] }
  const begun: FollowUp[] = []
  const sent = async (txHash: string) => {
    const records = await loadRecords(operations.view)
    const done = new Set(records.filter((r) => r.state !== "failed").map((r) => r.operationId))
    await db.write(async (w) => {
      if (!(await operations.apply(operationId, { type: "sent", txHash }, w)))
        throw new WalletError("invariant", "operation: no record for its sent")
      for (const tx of plan.after) {
        if (done.has(tx.operationId)) continue
        const at = page.now()
        begun.push(tx)
        await operations.begin(following(tx, split, options), at, w)
        await operations.apply(tx.operationId, { type: "handedOff", at }, w)
      }
    })
  }
  try {
    await runBegunOperation(
      session,
      flowCancelled(page.platform),
      operationId,
      async () => {
        const { wallet, contractService } = kit
        const calls = [
          ...(await linkAnnounceInteractions(
            wallet,
            contractService,
            LinkKind.Split,
            key,
            payloads,
          )),
          ...(await shareCalls(session, kit, saved, plan.posts)),
        ]
        await sendSponsored({ session, ...kit }, calls, { operationId, sent })
      },
      options,
    )
  } catch (error) {
    const failed = { type: "failed", cause: "interrupted", at: page.now(), quiet: true } as const
    for (const tx of begun) {
      await bestEffort("storage.unavailable", operations.apply(tx.operationId, failed))
      operations.release(tx.operationId)
    }
    throw error
  }
  for (const tx of begun)
    await bestEffort("request.undelivered", sendFollowUp(session, kit, saved, tx, options))
}

const operationIdOf = (index: number, version: number) =>
  `split_${index}_${version}_${crypto.randomUUID()}`

/** The first index past every split `store` holds: where a read of the chain picks up. */
async function pastHeld(store: Splits): Promise<number> {
  const held = await loadRecords(store.view)
  return held.length ? Math.max(...held.map((r) => r.index)) + 1 : 0
}

/** The first index past every split this device holds and the chain has. */
async function nextIndex(session: SplitSession, kit: SignerKit): Promise<number> {
  let index = await pastHeld(storeOf(session))
  for (let read = 0; read < MAX_SPLIT_SCAN; read++, index++) {
    const { seed } = await keyAt(session, index)
    if (!(await readSplit(kit.wallet.node, kit.contractService, seed))) return index
  }
  throw new WalletError("unknown", "too many splits to count")
}

/**
 * Saves a new split under the account's next index: the split and its share requests in one write,
 * then its publish as an Operation. An open place is paid at the split's own deposit address, when
 * the account has one ready. A tag with no account refuses the split before anything is saved.
 */
export async function createSplit(session: SplitSession, input: NewSplit): Promise<CreatedSplit> {
  const store = storeOf(session)
  const identity = session.identity.get().value
  if (!identity?.handle || !session.token)
    throw new WalletError("wallet.notReady", "no name or token yet")
  const kit = await signerKitOf(session)
  const info = await (await session.token.ready()).fetchTokenInformation()
  for (const { payer } of input.shares)
    if ("tag" in payer && !(await verifyTag(session.page, payer.tag)))
      throw new WalletError("contact.unregistered", payer.tag, { data: { tag: payer.tag } })
  const open = input.shares.some(({ payer }) => "open" in payer)
  const ready =
    open && session.sipaAddresses
      ? await bestEffort(
          "receive.addressUnread",
          session.sipaAddresses.readyAddress(CODE_ADDRESS_MAX_AGE_MS),
        )
      : null
  const origin = ready ? (await session.sipaDeposits.get(ready.address))?.origin : undefined
  const payDetails = input.ways.length ? await payDetailsRef(session, input.ways) : undefined
  const split: Split = {
    createdAt: Math.floor(session.page.now() / 1000) * 1000,
    note: input.note.trim(),
    token: { address: info.address, decimals: info.decimals, symbol: info.symbol },
    requester: {
      tag: identity.handle,
      ...(identity.address && { address: identity.address }),
      ...(input.myName && { name: input.myName }),
    },
    mineAtomic: input.mineAtomic,
    shares: input.shares.map(({ payer, amountAtomic }) => ({ payer, amountAtomic, state: "owed" })),
    ...(payDetails && { payDetails }),
    ...(ready &&
      origin && { deposit: { address: ready.address, deployment: sipaDeploymentTag(origin) } }),
    cancelled: false,
  }
  // Refuse a split the record could not hold before anything is saved.
  encodeSplit(split)
  const index = await nextIndex(session, kit)
  const key = await keyAt(session, index)
  const version = 1
  const operationId = operationIdOf(index, version)
  const rows = splitShareRows(split, index, key.seed, kit.wallet.networkId)
  await beginPublish(session, publishing(operationId, split, "split"), async (w) => {
    const saved = await store.apply({ type: "saved", index, version, operationId, ...split }, w)
    for (const row of rows) await session.requests.add(row, w)
    return saved
  })
  const saved = { index, key, version, split, operationId, first: true }
  void bestEffort("unknown", publish(session, kit, saved))
  return {
    index,
    url: shortSplitUrl(session.page.platform.links, key.seed, session.network),
  }
}

const splitOf = ({
  index: _index,
  version: _version,
  operationId: _operationId,
  ...split
}: Split & { index?: number; version: number; operationId?: string }): Split => split

/**
 * Takes split `index` as the chain holds it, in `w`: the Store keeps the version when it is newer,
 * and each share's request takes what the requester did on another device. A share confirmed there
 * reads paid another way here, and a cancel there cancels the shares still owed here. Neither ever
 * turns back, so an older version never undoes what this device's requests hold.
 */
async function adopt(
  session: SplitSession,
  index: number,
  seed: Uint8Array,
  found: FoundSplit,
  networkId: string,
  w: Write,
): Promise<void> {
  const { version, ...split } = found
  await storeOf(session).apply({ type: "found", index, version, ...split }, w)
  for (const [share, row] of splitShareRows(split, index, seed, networkId).entries()) {
    await session.requests.addIfAbsent(row, w)
    const { state } = split.shares[share]!
    if (state === "paidOutside") await session.requests.markPaidOutside(row.id, w)
    else if (split.cancelled && state === "owed") {
      await session.requests.cancel(row.id, session.page.now(), w)
    }
  }
}

/**
 * Split `index`'s next version: `change` applied to the newest this device or the chain holds,
 * one version past both, so readers never keep an older one. `ahead` is the chain's version when it
 * is newer than this device's, and `first` whether it has none. It reads the chain and writes nothing.
 */
async function nextVersion(
  session: SplitSession,
  kit: SignerKit,
  index: number,
  change: (split: Split) => Split,
) {
  const held = (await loadRecords(storeOf(session).view)).find((r) => r.index === index)
  if (!held) throw new WalletError("unknown", `no split ${index}`)
  const key = await keyAt(session, index)
  const found = await readSplit(kit.wallet.node, kit.contractService, key.seed)
  const ahead = found && found.version > held.version ? found : undefined
  const split = change(splitOf(ahead ?? held))
  const version = Math.max(found?.version ?? 0, held.version) + 1
  const operationId = operationIdOf(index, version)
  return { index, key, version, split, operationId, ahead, first: !found }
}

type NextVersion = Awaited<ReturnType<typeof nextVersion>>

/** Saves `next` as its split's newest version in `w`; it publishes once committed. */
const save = (session: SplitSession, next: NextVersion, w: Write) =>
  storeOf(session).apply(
    {
      type: "saved",
      index: next.index,
      version: next.version,
      operationId: next.operationId,
      ...next.split,
    },
    w,
  )

/**
 * Publishes split `index` again as its next version, with `change` applied, as `splitsPublish`'s
 * background Operation, and resolves once it is sent. When the chain holds a newer version, another
 * device published it: this device takes it instead and publishes nothing, and `splitsPublish`
 * publishes again from the requests that leaves, so nothing done there is undone.
 */
async function republish(
  session: SplitSession,
  kit: SignerKit,
  index: number,
  change: (split: Split) => Split,
): Promise<void> {
  const next = await nextVersion(session, kit, index, change)
  const { ahead } = next
  if (ahead) {
    await session.db.write((w) =>
      adopt(session, index, next.key.seed, ahead, kit.wallet.networkId, w),
    )
    return
  }
  await beginPublish(
    session,
    publishing(next.operationId, next.split, "split-update"),
    (w) => save(session, next, w),
    BY_TASK,
  )
  await publish(session, kit, next, BY_TASK)
}

/**
 * The requester confirms share `share` of split `index` was paid another way. Only its request
 * changes: `splitsPublish` publishes the share from it, so the two never disagree.
 */
export async function confirmSharePaid(
  session: SplitSession,
  index: number,
  share: number,
): Promise<void> {
  const { seed } = await keyAt(session, index)
  await session.requests.markPaidOutside(splitShareRequestId(seed, share))
}

/**
 * Saves split `index` cancelled, with the paid state each share's request holds, a confirm not
 * published yet included, read after the chain so a payment that lands meanwhile is kept. The
 * cancelled split and a newer version another device published commit in one write, with the
 * publish its caller sends. Its owed shares' requests stay open until that publish lands, as
 * `splitsPublish` cancels them, so a cancel that never lands leaves the split listed.
 */
async function saveCancel(
  session: SplitSession,
  kit: SignerKit,
  index: number,
  options?: BegunOptions,
) {
  const read = await nextVersion(session, kit, index, (split) => split)
  const requests = await session.requests.all()
  const next = {
    ...read,
    split: {
      ...(splitWithRequestStates(read.split, index, requests) ?? read.split),
      cancelled: true,
    },
  }
  await beginPublish(
    session,
    publishing(next.operationId, next.split, "split-update"),
    async (w) => {
      if (next.ahead)
        await adopt(session, index, next.key.seed, next.ahead, kit.wallet.networkId, w)
      return !!(await save(session, next, w))
    },
    options,
  )
  return next
}

/**
 * The requester stops asking: nobody pays split `index` any more. It resolves once the cancel is
 * saved, and publishes it after.
 */
export async function cancelSplit(session: SplitSession, index: number): Promise<void> {
  const kit = await signerKitOf(session)
  void bestEffort("unknown", publish(session, kit, await saveCancel(session, kit, index)))
}

/** Sends split `record`'s failed follow-up again, unless nobody it is for owes any more. */
async function sendFollowUpAgain(
  session: SplitSession,
  kit: SignerKit,
  record: SplitRecord,
  tx: FollowUp,
): Promise<void> {
  const split = splitOf(record)
  if (tx.shares.every((share) => split.shares[share]!.state !== "owed")) return
  const saved = { key: await keyAt(session, record.index), split }
  await beginPublish(session, following(tx, split, BY_TASK), async () => true, BY_TASK)
  await sendFollowUp(session, kit, saved, tx, BY_TASK)
}

/** Cancels split `index`'s share requests still owed, once its cancel landed. */
async function cancelOwedShares(
  session: SplitSession,
  index: number,
  requests: readonly PaymentRequest[],
): Promise<void> {
  const owed = requests.filter(
    (r) => r.direction === "outgoing" && r.split?.index === index && r.status === "pending",
  )
  if (owed.length === 0) return
  await session.db.write(async (w) => {
    for (const r of owed) await session.requests.cancel(r.id, session.page.now(), w)
  })
}

/** A failed read of the chain or publish tries again after a minute, backing off to an hour. */
const BACKOFF = { baseMs: 60_000, maxMs: 3_600_000 }

/**
 * The account's split Tasks. Once per session, `splitsRebuild` reads the splits past the highest one
 * the Store holds, then reads again the held splits someone still owes, newest first, at most 64 reads
 * in all a pass. Each version it reads is adopted with its share requests: what a new device has never
 * seen, a split another device made since, and what another device did to a held one.
 * `splitsPublish` publishes a split's next version whenever a share's request reads paid, or unpaid
 * after a reorg, so payers see it. It also publishes again a version whose publish failed, a tab
 * that closed before it was sent included, and a cancelled split stays cancelled. Once the split is
 * published, it sends again a follow-up that failed. Its sends are background. It tries every split
 * in a pass, then backs off when any of them failed.
 */
export function splitTasks(session: SplitSession): Task[] {
  const store = session.splits
  if (!store || !session.account) return []
  const account = session.account
  const needs = { wallet: session.wallet, contractService: session.contractService, account }
  const rebuild = task("splitsRebuild", {
    needs,
    after: { historyAtHead: true },
    every: "once",
    backoff: BACKOFF,
    run: async ({ wallet, contractService }) => {
      const read = async (index: number): Promise<boolean> => {
        const { seed } = await keyAt(session, index)
        const found = await readSplit(wallet.node, contractService, seed)
        if (found)
          await session.db.write((w) => adopt(session, index, seed, found, wallet.networkId, w))
        return found !== null
      }
      const from = await pastHeld(store)
      let reads = 0
      for (let index = from; reads < MAX_SPLIT_SCAN; index++) {
        reads++
        if (!(await read(index))) break
      }
      const owed = (await loadRecords(store.view))
        .filter((r) => r.index < from && !r.cancelled && r.shares.some((s) => s.state === "owed"))
        .sort((a, b) => b.index - a.index)
        .slice(0, MAX_SPLIT_SCAN - reads)
      for (const { index } of owed) await read(index)
    },
  })
  const sync = task("splitsPublish", {
    needs,
    on: {
      requests: session.requests.view,
      loaded: session.requests.loaded,
      held: store.view,
      operations: session.operations.view,
    },
    every: "once",
    backoff: BACKOFF,
    run: async ({ wallet, contractService, account, requests, loaded, held, operations }) => {
      if (!loaded || !held.loaded || !operations.loaded) return
      const kit = { wallet, contractService, account }
      const state = new Map(operations.records.map((r) => [r.operationId, r.state]))
      let unsent = 0
      for (const record of held.records) {
        const { index, cancelled, operationId } = record
        const publishing = operationId === undefined ? undefined : state.get(operationId)
        const unpublished = publishing === "failed"
        // A settled publish is dropped once it is old, so a missing one landed too.
        if (cancelled && (publishing === undefined || publishing === "settled")) {
          await cancelOwedShares(session, index, requests)
          continue
        }
        const changed = !cancelled && !!splitWithRequestStates(record, index, requests)
        if (!unpublished && !changed) {
          if (publishing === "local" || publishing === "sent") continue
          for (const tx of followUps(splitOf(record), index)) {
            if (state.get(tx.operationId) !== "failed") continue
            const done = await bestEffort(
              "request.undelivered",
              sendFollowUpAgain(session, kit, record, tx).then(() => true),
            )
            if (!done) unsent++
          }
          continue
        }
        const sent = cancelled
          ? saveCancel(session, kit, index, BY_TASK).then((next) =>
              publish(session, kit, next, BY_TASK),
            )
          : republish(
              session,
              kit,
              index,
              (split) => splitWithRequestStates(split, index, requests) ?? split,
            )
        const done = await bestEffort(
          "unknown",
          sent.then(() => true),
        )
        if (!done) unsent++
      }
      if (unsent) throw new WalletError("unknown", `${unsent} split publishes failed`)
    },
  })
  return [rebuild, sync]
}

/**
 * A split by the seed its link carries (0x-hex), read through `node`. A browser with no account has
 * no contract service; the bundled locator still finds it. Payers see shares turn paid, so it reads
 * again every minute while a page shows it.
 */
export function splitReads(
  query: QueryFactory,
  node: () => Pick<AztecNode, "getPrivateLogsByTags">,
) {
  return query<[string], FoundSplit | null>("split", {
    load: (seed) => readSplit(node(), bundledLinkLocator, hexToBytes(seed as Hex)),
    poll: 60_000,
  })
}

export type SplitReads = ReturnType<typeof splitReads>

/** How often a split link opened before its publish landed looks for it again. */
const SPLIT_ARRIVAL_POLL_MS = 5_000

/**
 * A split by its link's seed, read until it is first found: a link shared before its publish landed
 * opens within seconds of it, where `splitReads` would wait out its minute.
 */
export function splitArrivals(
  query: QueryFactory,
  node: () => Pick<AztecNode, "getPrivateLogsByTags">,
): SplitReads {
  return query<[string], FoundSplit | null>("splitArrival", {
    load: (seed) => readSplit(node(), bundledLinkLocator, hexToBytes(seed as Hex)),
    poll: SPLIT_ARRIVAL_POLL_MS,
    final: (found) => found !== null,
  })
}
