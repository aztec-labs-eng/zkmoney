/**
 * The account's split bills: creating one, marking a share paid outside zk.money, and saving a
 * split again. Each save publishes the split's next version in one sponsored tx under the key its
 * master secret derives from the split's index, so a new device finds it. No passkey is asked for.
 */
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  encodeSplit,
  readSplit,
  splitShareRequestId,
  withSharePaidOutside,
  type FoundSplit,
  type Split,
  type SplitPayer,
  type Splits,
  type StoredRequest,
} from "@obsidion/front-core"
import { linkRecordPayloads, LinkKind, type LinkKey } from "@obsidion/sdk"
import { parseUnits } from "viem"
import { announceRequest, resolveContact } from "../../contacts/contactPay"
import { runOperation } from "../../operations/operations"
import type { ClaimSponsorDeps } from "../../registration/claimSponsorship"
import { signerKitOf, type Session } from "../../../session/session"
import { announceLink } from "../shortRequestLink"
import { centsAmount } from "./splitDraft"
import { scanSplits, splitAccount, type SplitSession } from "./splitReads"
import copy from "./splitSave.copy"

/** Publishes `split` as version `version` of split `index`, as an Operation the bell reports. */
function publish(
  session: Pick<Session, "operations" | "page">,
  deps: ClaimSponsorDeps,
  key: LinkKey,
  version: number,
  split: Split,
  operationId: string,
) {
  const payloads = linkRecordPayloads({ version, bytes: encodeSplit(split) })
  const { operations } = session
  void bestEffort(
    "unknown",
    runOperation(session, { operationId, flow: "split", summary: copy.summary }, async (op) => {
      await operations.apply(operationId, { type: "handedOff", at: Date.now() })
      await announceLink(deps, LinkKind.Split, key, payloads, op)
    }),
  )
}

const splitOf = ({ createdAt, note, mineAtomic, shares, ways, token }: Split): Split => ({
  createdAt,
  note,
  mineAtomic,
  shares,
  ways,
  token,
})

/** A new split as the screen names it, in cents; the token comes from the account. */
export interface NewSplit {
  note: string
  mineCents: number
  shares: readonly { payer: SplitPayer; cents: number }[]
  ways: readonly number[]
}

/** The tagged shares' requests as their contacts get them. */
function contactRequest(row: Omit<StoredRequest, "status">) {
  const { requesterTag, amountAtomic, tokenAddress, tokenDecimals, networkId } = row
  if (!requesterTag || !amountAtomic || !tokenAddress || tokenDecimals === undefined || !networkId)
    throw new WalletError("unknown", "a share's request is incomplete")
  return {
    tag: row.contactTag,
    requestId: row.id,
    requesterTag,
    amountAtomic,
    token: { address: tokenAddress, symbol: row.asset, decimals: tokenDecimals },
    networkId,
    note: row.note,
  }
}

/** Sends a tagged share's request to its contact again; throws when it did not reach them. */
export function sendShare(
  session: Pick<Session, "page">,
  row: Omit<StoredRequest, "status">,
): Promise<void> {
  return announceRequest(session, contactRequest(row))
}

export interface CreatedSplit {
  index: number
  /** The tagged shares whose request did not reach their contact, by share, with the reason. */
  unsent: { share: number; error: unknown }[]
}

/**
 * Saves a new split under the account's next index: the split and its share requests in one write,
 * then its publish as an Operation, then each tagged share's request to its contact. A tag with no
 * account refuses the split before anything is saved; a request that did not go out is named in
 * `unsent`, for the screen to send again.
 */
export async function createSplit(
  session: SplitSession & Pick<Session, "operations" | "page" | "token">,
  deps: ClaimSponsorDeps,
  input: NewSplit,
): Promise<CreatedSplit> {
  if (!session.token) throw new WalletError("wallet.notReady", "no token")
  const token = await (await session.token.ready()).fetchTokenInformation()
  const account = await splitAccount(session)
  const index = await scanSplits(session, (seed) =>
    readSplit(deps.wallet.node, deps.contractService, seed),
  )
  const key = account.keyAt(index)
  for (const { payer } of input.shares) if ("tag" in payer) await resolveContact(session, payer.tag)
  const atomic = (cents: number) => parseUnits(centsAmount(cents), token.decimals)
  const split: Split = {
    createdAt: Math.floor(Date.now() / 1000) * 1000,
    note: input.note,
    mineAtomic: atomic(input.mineCents),
    shares: input.shares.map(({ payer, cents }) => ({
      payer,
      amountAtomic: atomic(cents),
      paidOutside: false,
    })),
    ways: input.ways,
    token: { address: token.address, decimals: token.decimals, symbol: token.symbol },
  }
  // Refuse a split the record could not hold before anything is saved.
  encodeSplit(split)
  const version = 1
  const operationId = `split_${index}_${version}_${crypto.randomUUID()}`
  const rows = account.shareRows({ index, version, ...split }, key)
  await session.db.write(async (w) => {
    await session.splits.apply({ type: "saved", index, version, operationId, ...split }, w)
    for (const row of rows) await session.requests.add(row, w)
  })
  publish(session, deps, key, version, split, operationId)
  const unsent: CreatedSplit["unsent"] = []
  for (const [share, row] of rows.entries()) {
    if (row.kind !== "contact") continue
    try {
      await sendShare(session, row)
    } catch (error) {
      unsent.push({ share, error })
    }
  }
  return { index, unsent }
}

/**
 * Publishes split `index` again as its next version, with `change` applied: one past the newest this
 * device or the chain holds, so readers never keep an older one.
 */
async function republish(
  session: SplitSession & Pick<Session, "operations" | "page">,
  deps: ClaimSponsorDeps,
  index: number,
  change: (split: Split) => Split,
): Promise<LinkKey> {
  const account = await splitAccount(session)
  const held = session.splits.view.get().records.find((r) => r.index === index)
  if (!held) throw new WalletError("unknown", `no split ${index}`)
  const key = account.keyAt(index)
  const found: FoundSplit | null = await readSplit(deps.wallet.node, deps.contractService, key.seed)
  const newest = found && found.version > held.version ? found : held
  const split = change(splitOf(newest))
  const version = Math.max(found?.version ?? 0, held.version) + 1
  const operationId = `split_${index}_${version}_${crypto.randomUUID()}`
  await session.splits.apply({ type: "saved", index, version, operationId, ...split })
  publish(session, deps, key, version, split, operationId)
  return key
}

/** Marks share `share` of split `index` paid outside zk.money, on this device and on chain. */
export async function markSharePaid(
  session: SplitSession & Pick<Session, "operations" | "page">,
  deps: ClaimSponsorDeps,
  index: number,
  share: number,
): Promise<void> {
  const key = await republish(session, deps, index, (s) => withSharePaidOutside(s, share))
  await session.requests.markPaidOutside(splitShareRequestId(key, share))
}

/** Saves split `index` again, for a publish that failed: a new device finds it only once one lands. */
export async function saveSplitAgain(
  session: SplitSession & Pick<Session, "operations" | "page">,
  deps: ClaimSponsorDeps,
  index: number,
): Promise<void> {
  await republish(session, deps, index, (s) => s)
}

/** The split's actions from a screen: the account's signer, once ready, sends them. */
export function splitActions(session: Session, splits: Splits) {
  const held = {
    auth: session.auth,
    identity: session.identity,
    page: session.page,
    db: session.db,
    requests: session.requests,
    operations: session.operations,
    token: session.token,
    splits,
  }
  const deps = async () => ({ session, ...(await signerKitOf(session)) })
  return {
    create: async (input: NewSplit) => createSplit(held, await deps(), input),
    markPaid: async (index: number, share: number) =>
      markSharePaid(held, await deps(), index, share),
    saveAgain: async (index: number) => saveSplitAgain(held, await deps(), index),
  }
}
