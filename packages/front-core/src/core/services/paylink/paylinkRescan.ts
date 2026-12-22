import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  PAYLINK_MIN_CLAIM_WINDOW_SECONDS,
  PaylinkActionEnum,
  TokenActionEnum,
} from "@obsidion/core/constants"
import type {
  PaylinkService,
  RecoveredPaylinkParams,
  ScannedTransferEvent,
  TransferEventSource,
} from "@obsidion/sdk"
import type { OnNetwork, PaylinkTransaction } from "../../../types"
import type { Transfers } from "../../../engine/transfers/transfers"
import type { Database, Write } from "../../../engine/store/database"
import { fundingOf, linkIdFor, recordOf, type Paylinks } from "../../../engine/paylinks/paylinks"
import type { PaylinkRecord } from "../../../engine/paylinks/paylinkTransition"
import {
  buildTokenInTxService,
  payoutRow,
  TRANSFER_SCAN_REORG_MARGIN,
} from "../../../engine/transfers/transferEvents"
import { bestEffort, WalletError } from "../../../engine/errors"

const CURSOR_PREFIX = "acct/paylinkRescanCursor/"

export interface PaylinkRescanDeps {
  source: Pick<
    TransferEventSource,
    "headBlock" | "listIncoming" | "blockTimestampMs" | "anchorBlock"
  >
  db: Database
  accountAddress: string
  masterSecret: Fr
  networkId: string
  endpointScope?: string
  signal?: AbortSignal
  paylinkService: Pick<
    PaylinkService,
    "recoverPaylinkFromTransfer" | "paylinkClaimBlock" | "sync_note"
  >
  linkFor: (params: RecoveredPaylinkParams) => string | Promise<string>
  store: Pick<Transfers, "record">
  links: Pick<Paylinks, "byHash" | "get" | "put" | "apply">
  token: { address: string; symbol: string; decimals: number }
  fromBlock?: number
  now: () => number
}

export interface PaylinkRescanResult {
  created: PaylinkRecord[]
  complete: boolean
}

export async function rebuildPaylinks(deps: PaylinkRescanDeps): Promise<PaylinkRescanResult> {
  const created: PaylinkRecord[] = []
  const partial = { created, complete: false }
  if (deps.signal?.aborted) return partial
  const me = deps.accountAddress.toLowerCase()
  const head = await deps.source.headBlock()
  if (deps.signal?.aborted) return partial
  const anchor = Math.min(head, (await deps.source.anchorBlock?.()) ?? head)
  const scope = deps.endpointScope ? `/${deps.endpointScope}` : ""
  const cursorKey = `${CURSOR_PREFIX}${deps.networkId}${scope}/${me}`
  const start = deps.fromBlock ?? 1
  const cursor = block(await deps.db.get(cursorKey))
  const from = Math.max(start, Math.min(cursor ?? start, anchor) - TRANSFER_SCAN_REORG_MARGIN)
  if (deps.signal?.aborted) return partial
  const events = [...(await deps.source.listIncoming(from, head + 1))].sort(
    (a, b) => a.blockNumber - b.blockNumber,
  )
  const payouts = new Map(
    events
      .filter((e) => e.to.toLowerCase() === me && e.from.toLowerCase() !== me)
      .map((e) => [e.from.toLowerCase(), e]),
  )
  let heldAt: number | undefined
  const writes: Filing[] = []
  for (const event of events) {
    if (deps.signal?.aborted) break
    if (!event.paylinkCreated || event.from.toLowerCase() !== me) continue
    const payout = payouts.get(event.to.toLowerCase())
    if (await deps.links.byHash(event.txHash)) {
      if (payout && !deps.signal?.aborted) writes.push(await settlePayout(deps, event, payout))
      continue
    }
    if (deps.signal?.aborted) break
    const params = await deps.paylinkService.recoverPaylinkFromTransfer(event, deps.masterSecret)
    if (deps.signal?.aborted) break
    if (!params) continue
    const claimBlock = await deps.paylinkService.paylinkClaimBlock(params)
    const spent = claimBlock !== undefined
    if (deps.signal?.aborted) break
    let note
    if (!spent) {
      note = await bestEffort(
        "paylink.noteUnread",
        deps.paylinkService.sync_note(params).catch((error: unknown) => {
          throw new WalletError("paylink.noteUnread", event.txHash, { cause: error })
        }),
      )
      if (!note) {
        heldAt ??= event.blockNumber
        continue
      }
      if (deps.signal?.aborted) break
    }
    const outcome = spent ? spentOutcome(event, payout) : undefined
    const timestamp = await blockTime(deps, event.blockNumber)
    const claimedAt = outcome === "claimed" ? await blockTime(deps, claimBlock!) : undefined
    const refundKind =
      outcome === "refunded"
        ? refundKindOf(
            await deps.source.blockTimestampMs(event.blockNumber),
            await deps.source.blockTimestampMs(payout!.blockNumber),
          )
        : undefined
    if (deps.signal?.aborted) break
    const paylink = await deps.linkFor(params)
    if (deps.signal?.aborted) break
    const row = payRow({
      networkId: deps.networkId,
      txHash: event.txHash,
      flavor: event.paylinkCreated.flavor,
      token: buildTokenInTxService(deps.token),
      amountAtomic: BigInt(event.amount),
      timestamp,
      blockNumber: event.blockNumber,
      to: params.email,
      payToEmailSecret: params.secret.toString(),
      obsidionAccountAddress: deps.accountAddress,
      tokenAddress: deps.token.address,
      paylink,
      fallbackSecret: params.fallbackSecret.toString(),
      fromClaimable: note?.claimableFrom,
      untilClaimable: note?.claimableUntil,
      refundableUntil: note?.refundableUntil,
      memo: event.memo,
      ...(outcome === "claimed"
        ? { isClaimed: true, claimedAt, claimedBy: payout ? ("self" as const) : ("chain" as const) }
        : {}),
      ...(outcome === "refunded"
        ? { isRefunded: true, refundTxHash: payout!.txHash, ...(refundKind ? { refundKind } : {}) }
        : {}),
    })
    const link = recordOf({ ...row, networkId: row.networkId.toLowerCase() }, linkIdFor(params))
    writes.push(async (w) => {
      if (!(await deps.links.get(link.id, w)) && !(await deps.links.byHash(row.txHash, w))) {
        created.push(link)
        await deps.links.put(link, w)
      }
      await deps.store.record(fundingOf(row), {}, w)
    })
    if (payout && !deps.signal?.aborted) {
      writes.push(await writePayout(deps, event, payout, outcome!))
    }
  }
  if (deps.signal?.aborted) return partial
  const next = heldAt === undefined ? anchor : Math.min(anchor, heldAt - 1)
  await deps.db.write(async (w) => {
    for (const write of writes) await write(w)
    if (next >= 1) w.put(cursorKey, String(next))
  })
  return { created, complete: !deps.signal?.aborted && heldAt === undefined }
}

type Filing = (w: Write) => Promise<void>

function payRow(
  fields: OnNetwork<Omit<PaylinkTransaction, "id" | "action" | "emailPaymentAction" | "status">> & {
    payToEmailSecret: string
  },
): OnNetwork<PaylinkTransaction> & { payToEmailSecret: string } {
  return {
    ...fields,
    id: fields.txHash.toLowerCase(),
    action: PaylinkActionEnum.PAY,
    emailPaymentAction: PaylinkActionEnum.PAY,
    status: "success",
    isClaimed: fields.isClaimed ?? false,
    ...(fields.isRefunded ? { paylink: undefined } : {}),
  }
}

function spentOutcome(
  funding: ScannedTransferEvent,
  payout: ScannedTransferEvent | undefined,
): "claimed" | "refunded" {
  if (!payout) return "claimed"
  if (payout.paylinkPayout) return "claimed"
  const forwarded =
    (funding.senderTag !== undefined && payout.senderTag === funding.senderTag) ||
    (funding.memo !== undefined && payout.memo === funding.memo)
  return forwarded ? "claimed" : "refunded"
}

async function settlePayout(
  deps: PaylinkRescanDeps,
  funding: ScannedTransferEvent,
  payout: ScannedTransferEvent,
): Promise<Filing> {
  const outcome = spentOutcome(funding, payout)
  const writePayoutRow = await writePayout(deps, funding, payout, outcome)
  const at = await blockTime(deps, payout.blockNumber)
  const refundedAt =
    outcome === "refunded" ? await deps.source.blockTimestampMs(payout.blockNumber) : undefined
  const epoch = (await deps.links.byHash(funding.txHash))?.reorgEpoch
  return async (w) => {
    const link = await deps.links.byHash(funding.txHash, w)
    if (link) {
      await deps.links.apply(
        link.id,
        outcome === "refunded"
          ? {
              type: "refunded",
              refundTxHash: payout.txHash,
              refundKind: refundKindOf(link.timestamp, refundedAt, link.untilClaimable),
            }
          : { type: "claimed", at, epoch, refundInFlight: false, by: "self" },
        w,
      )
    }
    await writePayoutRow(w)
  }
}

const SURELY_CANCELLED_MS = Number(PAYLINK_MIN_CLAIM_WINDOW_SECONDS - 3_600n) * 1_000

function refundKindOf(
  fundedAt: number | undefined,
  refundedAt: number | undefined,
  untilClaimable?: number,
): PaylinkTransaction["refundKind"] {
  if (refundedAt === undefined) return undefined
  if (untilClaimable !== undefined)
    return refundedAt > untilClaimable * 1_000 ? "reclaim" : "cancel"
  if (fundedAt === undefined || refundedAt < fundedAt) return undefined
  return refundedAt - fundedAt < SURELY_CANCELLED_MS ? "cancel" : undefined
}

async function writePayout(
  deps: PaylinkRescanDeps,
  funding: ScannedTransferEvent,
  payout: ScannedTransferEvent,
  outcome: "claimed" | "refunded",
): Promise<Filing> {
  const timestamp = await blockTime(deps, payout.blockNumber)
  const row = payoutRow({
    action: outcome === "refunded" ? PaylinkActionEnum.CLAIM_BACK : PaylinkActionEnum.CLAIM,
    networkId: deps.networkId,
    txHash: payout.txHash,
    flavor: funding.paylinkCreated!.flavor,
    token: buildTokenInTxService(deps.token),
    amountAtomic: BigInt(payout.amount),
    timestamp,
    blockNumber: payout.blockNumber,
    memo: payout.memo,
  })
  return async (w) => void (await deps.store.record(row, { replaces: TokenActionEnum.RECEIVE }, w))
}

async function blockTime(deps: PaylinkRescanDeps, blockNumber: number): Promise<number> {
  return (await deps.source.blockTimestampMs(blockNumber)) ?? deps.now()
}

function block(raw: string | undefined): number | undefined {
  const n = Number(raw ?? NaN)
  return Number.isFinite(n) && n > 0 ? n : undefined
}
