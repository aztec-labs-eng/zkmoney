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
  type Splits,
  type Task,
  type Write,
} from "@obsidion/front-core/headless"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { bundledLinkLocator, linkRecordPayloads, LinkKind, type LinkKey } from "@obsidion/sdk"
import { flowCancelled } from "../../operations/flowCancelled"
import { runBegunOperation, type BegunOptions } from "../../operations/operations"
import { CODE_ADDRESS_MAX_AGE_MS } from "../../receive/receiveCode"
import { fmt } from "../../fmt"
import copy from "../../splits/splits.copy"
import { requestBroadcaster } from "../contacts/inbox"
import { payAmount } from "../requests/payMethods"
import { verifyTag } from "../contacts/registryResolution"
import { resolveXmtpAddress } from "../contacts/requestActions"
import { announceOutgoingRequest } from "../contacts/requestFlow"
import type { SipaAddresses } from "../deposit/sipaAddresses"
import { payDetailsRef, type PayDetailsSession } from "../payDetails/payDetails"
import { announceLink, beginPublish, BY_TASK } from "../requests/shortRequest"
import { shortSplitUrl } from "../shortLinks"

export type SplitSession = PayDetailsSession &
  Pick<Session, "db" | "identity" | "token" | "network" | "sipaDeposits" | "xmtpClient"> & {
    page: Page
    splits: Splits | null
    requests: Requests
    sipaAddresses: SipaAddresses | null
  }

type SignerKit = Awaited<ReturnType<typeof signerKitOf>>

export interface NewSplit {
  note: string
  myName?: string
  mineAtomic: bigint
  shares: readonly { payer: SplitPayer; amountAtomic: bigint }[]
  ways: readonly number[]
}

export interface CreatedSplit {
  index: number
  url: string
  unsent: readonly number[]
}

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

export async function splitUrl(session: SplitSession, index: number): Promise<string> {
  const { seed } = await keyAt(session, index)
  return shortSplitUrl(session.page.platform.links, seed, session.network)
}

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

interface Saved {
  key: LinkKey
  version: number
  split: Split
  operationId: string
}

function publish(
  session: SplitSession,
  kit: SignerKit,
  { key, version, split, operationId }: Saved,
  options?: BegunOptions,
): Promise<void> {
  const payloads = linkRecordPayloads({ version, bytes: encodeSplit(split) })
  return runBegunOperation(
    session,
    flowCancelled(session.page.platform),
    operationId,
    (op) => announceLink({ session, ...kit }, LinkKind.Split, key, payloads, op),
    options,
  )
}

const operationIdOf = (index: number, version: number) =>
  `split_${index}_${version}_${crypto.randomUUID()}`

async function pastHeld(store: Splits): Promise<number> {
  const held = await loadRecords(store.view)
  return held.length ? Math.max(...held.map((r) => r.index)) + 1 : 0
}

async function nextIndex(session: SplitSession, kit: SignerKit): Promise<number> {
  let index = await pastHeld(storeOf(session))
  for (let read = 0; read < MAX_SPLIT_SCAN; read++, index++) {
    const { seed } = await keyAt(session, index)
    if (!(await readSplit(kit.wallet.node, kit.contractService, seed))) return index
  }
  throw new WalletError("unknown", "too many splits to count")
}

async function announceShares(
  session: SplitSession,
  networkId: string,
  rows: ReturnType<typeof splitShareRows>,
  token: Split["token"],
): Promise<number[]> {
  const broadcaster = requestBroadcaster(session)
  const unsent: number[] = []
  for (const [share, row] of rows.entries()) {
    if (row.kind !== "contact") continue
    const delivered =
      !!broadcaster &&
      !!row.requesterTag &&
      (await announceOutgoingRequest(row, {
        broadcaster,
        resolveXmtpAddress: (tag) => resolveXmtpAddress(session, tag),
        requesterTag: row.requesterTag,
        networkId,
        token,
      }))
    if (!delivered) unsent.push(share)
  }
  return unsent
}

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
  encodeSplit(split)
  const index = await nextIndex(session, kit)
  const key = await keyAt(session, index)
  const version = 1
  const operationId = operationIdOf(index, version)
  const networkId = kit.wallet.networkId
  const rows = splitShareRows(split, index, key.seed, networkId)
  await beginPublish(session, publishing(operationId, split, "split"), async (w) => {
    const saved = await store.apply({ type: "saved", index, version, operationId, ...split }, w)
    for (const row of rows) await session.requests.add(row, w)
    return saved
  })
  void bestEffort("unknown", publish(session, kit, { key, version, split, operationId }))
  const unsent = await announceShares(session, networkId, rows, split.token)
  return {
    index,
    url: shortSplitUrl(session.page.platform.links, key.seed, session.network),
    unsent,
  }
}

const splitOf = ({
  index: _index,
  version: _version,
  operationId: _operationId,
  ...split
}: Split & { index?: number; version: number; operationId?: string }): Split => split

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
  return { index, key, version, split, operationId: operationIdOf(index, version), ahead }
}

type NextVersion = Awaited<ReturnType<typeof nextVersion>>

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

export async function confirmSharePaid(
  session: SplitSession,
  index: number,
  share: number,
): Promise<void> {
  const { seed } = await keyAt(session, index)
  await session.requests.markPaidOutside(splitShareRequestId(seed, share))
}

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

export async function cancelSplit(session: SplitSession, index: number): Promise<void> {
  const kit = await signerKitOf(session)
  void bestEffort("unknown", publish(session, kit, await saveCancel(session, kit, index)))
}

export async function sendShareAgain(
  session: SplitSession,
  index: number,
  share: number,
): Promise<boolean> {
  const held = storeOf(session)
    .view.get()
    .records.find((r) => r.index === index)
  if (!held) return false
  const { seed } = await keyAt(session, index)
  const row = await session.requests.get(splitShareRequestId(seed, share))
  if (!row) return false
  const kit = await signerKitOf(session)
  const unsent = await announceShares(session, kit.wallet.networkId, [row], held.token)
  return unsent.length === 0
}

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

const BACKOFF = { baseMs: 60_000, maxMs: 3_600_000 }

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
        if (cancelled && (publishing === undefined || publishing === "settled")) {
          await cancelOwedShares(session, index, requests)
          continue
        }
        const changed = !cancelled && !!splitWithRequestStates(record, index, requests)
        if (!unpublished && !changed) continue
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

const SPLIT_ARRIVAL_POLL_MS = 5_000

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
