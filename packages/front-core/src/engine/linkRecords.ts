import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ObsidionWallet, PaylinkParams, TokenService } from "@obsidion/sdk"
import type { TokenInTxService } from "../types/tokens"
import type { Database, Write } from "./database"
import type { OperationKind } from "./operationTransition"
import { refundRuns, type Operations } from "./operations"
import { linkIdFor, type Paylinks } from "./paylinks"
import type { PaylinkRecord } from "./paylinkTransition"

/** The stores a link's writes commit to together. */
export interface LinkStores {
  paylinks: Paylinks
  operations: Operations
  db: Database
}

/** The wallet and token whose names a claim's or refund's row shows. */
export interface PayoutDeps {
  wallet: Pick<ObsidionWallet, "networkId">
  tokenService: Pick<TokenService, "fetchTokenInformation">
}

/** The wallet token as a link's record, and its claim's or refund's row, show it. */
export async function linkToken(
  deps: PayoutDeps,
  amount: { atomic: bigint; human: number } | undefined,
): Promise<TokenInTxService> {
  const token = await deps.tokenService.fetchTokenInformation()
  return {
    symbol: token.symbol,
    name: token.name,
    address: token.address,
    logo: "",
    amount: amount?.human ?? 0,
    decimals: token.decimals,
    // Single USD-pegged asset; the activity feed multiplies amount × price.
    price: 1,
    hasUnknownAmount: amount === undefined,
  }
}

export type Payout = Extract<OperationKind, { kind: "paylink-claim" | "paylink-refund" }>

/** What a claim's or refund's row shows. */
export async function payout(
  deps: PayoutDeps,
  kind: Payout["kind"],
  params: PaylinkParams,
  amount: { atomic: bigint; human: number } | undefined,
): Promise<Payout> {
  return {
    kind,
    payload: {
      networkId: deps.wallet.networkId.toLowerCase(),
      token: await linkToken(deps, amount),
      amountAtomic: String(amount?.atomic ?? 0n),
      flavor: params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct",
      linkId: linkIdFor(params),
    },
  }
}

/** The operation's one-line name, e.g. "$25 paylink". */
export function linkSummary(amount: string | number | null | undefined): string {
  return amount == null ? "Paylink" : `$${amount} paylink`
}

/** Runs `fn` in one write, once the operations and link stores are open. */
export async function writing<T>(
  { operations, paylinks, db }: LinkStores,
  fn: (w: Write) => Promise<T>,
): Promise<T> {
  await Promise.all([operations.ready, paylinks.ready])
  return db.write(fn)
}

/**
 * The link `account` made that `params` names. The flavor and the rollup are part of its identity,
 * so same-day direct and email links, and two rollups' links, never share one.
 */
export async function createdLink(
  { paylinks }: Pick<LinkStores, "paylinks">,
  params: PaylinkParams,
  account?: string,
  w?: Write,
): Promise<PaylinkRecord | undefined> {
  const link = await paylinks.get(linkIdFor(params), w)
  return link && (account === undefined || link.obsidionAccountAddress === account)
    ? link
    : undefined
}

/** When this account created the link, marks it claimed by this account, seen at `at`. */
export async function markLinkClaimed(
  stores: Pick<LinkStores, "paylinks" | "operations">,
  params: PaylinkParams,
  account: string,
  at: number,
): Promise<void> {
  const link = await createdLink(stores, params, account)
  if (!link) return
  await stores.paylinks.apply(link.id, {
    type: "claimed",
    at,
    epoch: link.reorgEpoch,
    refundInFlight: refundRuns(stores.operations, link.id),
    by: "self",
  })
}
