/** The stores a link's writes commit to together. */
export type LinkStores = Pick<Session, "paylinks" | "operations" | "db">

/** The wallet token as a link's record, and its claim's or refund's row, show it. */
async function linkToken(
  deps: ReadyPaylinkDeps,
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

type Payout = Extract<OperationKind, { kind: "paylink-claim" | "paylink-refund" }>

/** What a claim's or refund's row shows. */
async function payout(
  deps: ReadyPaylinkDeps,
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
function linkSummary(amount: string | number | null | undefined): string {
  return amount == null ? "Paylink" : `$${amount} paylink`
}

/** Runs `fn` in one write, once the operations and link stores are open. */
async function writing<T>(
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
async function createdLink(
  { paylinks }: LinkStores,
  params: PaylinkParams,
  account?: string,
  w?: Write,
): Promise<PaylinkRecord | undefined> {
  const link = await paylinks.get(linkIdFor(params), w)
  return link && (account === undefined || link.obsidionAccountAddress === account)
    ? link
    : undefined
}

/** Marks the creator's link refunded, with the refund's hash: the link carries the round trip. */
export async function markLinkRefunded(
  stores: LinkStores,
  params: PaylinkParams,
  account: string,
  refundTxHash?: string,
  refundKind?: PaylinkRecovery,
): Promise<void> {
  const link = await createdLink(stores, params, account)
  if (!link) return
  await stores.paylinks.apply(link.id, { type: "refunded", refundTxHash, refundKind })
}

/**
 * Saves a submitted refund's hash on its operation and on the creator's link in one write; the
 * sweep settles the link from that pair. A refund by fragment alone has no link here.
 */
export async function saveRefundSubmitted(
  stores: LinkStores,
  operationId: string,
  params: PaylinkParams,
  account: string,
  refundTxHash: string,
  refundKind: PaylinkRecovery,
): Promise<void> {
  const { operations, paylinks } = stores
  await writing(stores, async (w) => {
    if (!(await operations.apply(operationId, { type: "sent", txHash: refundTxHash }, w)))
      throw new WalletError("invariant", "paylink refund: no record for its hash")
    const link = await createdLink(stores, params, account, w)
    if (link)
      await paylinks.apply(link.id, { type: "refundSubmitted", refundTxHash, refundKind }, w)
  })
}

/** This device's link for a fragment: presence marks the viewer as the creator. */
export async function creatorLinkFor(
  stores: LinkStores,
  fragment: string,
): Promise<PaylinkRecord | null> {
  let params
  try {
    params = decodePaylinkInline(fragment)
  } catch {
    return null
  }
  return (await createdLink(stores, params)) ?? null
}
