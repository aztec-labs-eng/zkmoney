/**
 * Whether the creator can take the link back now, only once it expires, or not at all because its
 * escrow is spent: `spending` until an L1 checkpoint holds the spend, since a reorg can reopen the
 * link. Read from the chain, as `recoverSponsoredLink` decides the same.
 */
export async function linkRefundable(
  deps: ViewLinkDeps,
  row: Pick<PaylinkRecord, "untilClaimable" | "refundableUntil"> | null,
  fragment: string,
): Promise<"now" | "later" | "spending" | "spent"> {
  const spentAt = await linkClaimBlock(deps, fragment)
  if (spentAt !== undefined)
    return spentAt <= (await deps.wallet.node.getBlockNumber("checkpointed")) ? "spent" : "spending"
  const now = await latestChainSeconds(deps.wallet.node)
  if (row?.untilClaimable != null && now > row.untilClaimable) return "now"
  return row?.refundableUntil != null && canCancelAt(row.refundableUntil, now) ? "now" : "later"
}

/**
 * The escrow refunds the token baked into its note. For a link created on a retired deployment
 * that is the historic l2Token, so the refund runs through that generation's token service, TEE
 * signer and ClaimFPC; a row without a token, on the current token, or on a delisted one keeps the
 * live deps.
 */
export async function refundDepsForRow(
  deps: ReadyPaylinkDeps,
  row: Pick<PaylinkRecord, "tokenAddress"> | null,
): Promise<{ deps: ReadyPaylinkDeps; tuple?: OxideEnvTuple }> {
  const tokenAddress = row?.tokenAddress
  const current = deps.tokenService.tokenAddressOrNull?.toString()
  if (!tokenAddress || !current || tokenAddress.toLowerCase() === current.toLowerCase()) {
    return { deps }
  }
  const { config, chain } = deps.session.page
  const historic = await findHistoricTuple(config, tokenAddress)
  if (!historic) {
    throw new Error(`The refund token ${tokenAddress} has no available deployment`)
  }
  const context = await historicTokenContext(chain, deps.wallet, deps.account, historic)
  return { deps: { ...deps, ...context }, tuple: historic }
}

async function recoverSponsoredLinkFlow(
  op: OperationHandle,
  liveDeps: ReadyPaylinkDeps,
  fragment: string,
  params: PaylinkParams,
  onStage?: (stage: CreateStage) => void,
  onTxHash?: TxHashCallback,
): Promise<string> {
  onStage?.("building")
  const flavor: LinkFlavor =
    params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct"
  // The offer was made from a polled tip that may be seconds old; the refund tx expires at
  // `refundable_until` unless the link is already past expiry. Re-read once before anything is
  // proven or recorded.
  const stores = liveDeps.session
  const row = await creatorLinkFor(stores, fragment)
  const now = await latestChainSeconds(liveDeps.wallet.node)
  // The escrow pays only its creator: another account's refund would fail after proving.
  if (row && !linkMadeBy(row, liveDeps.account.getAddress().toString())) {
    throw new Error("Only the account that made this link can take it back")
  }
  const { deps, tuple } = await refundDepsForRow(liveDeps, row)
  const svc = service(deps)
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED, { tuple })
  const expired = row?.untilClaimable != null && now > row.untilClaimable
  const refundKind: PaylinkRecovery = expired ? "reclaim" : "cancel"
  if (!expired && row?.refundableUntil != null && !canCancelAt(row.refundableUntil, now)) {
    throw new PaylinkWindowClosedError()
  }
  const decimals = tokenDecimalsForNetwork(liveDeps.session.page.config.network)
  // The link carries no amount; the create row does.
  const rowAmount = row?.token?.amount
  op.describe(linkSummary(rowAmount))
  const { operationId } = op
  // The row's amount, and the token a retired deployment refunds.
  await startPayout(
    op,
    deps,
    "paylink-refund",
    params,
    row && rowAmount !== undefined ? { atomic: row.amountAtomic, human: rowAmount } : undefined,
  )
  onStage?.("proving")
  const account = deps.account.getAddress().toString()
  const submission = trackSubmission(liveDeps.session.page.prover.progress, operationId)
  let txHash: string
  try {
    txHash = await svc.refundSponsoredPaylink(params, sponsor, {
      operationId,
      // The creator row learns of the refund before submit too: after a reload the claim
      // reconciler would otherwise read the spent note as a recipient's claim.
      onTxHash: async (hash, tx) => {
        await onTxHash?.(hash, tx)
        await saveRefundSubmitted(stores, operationId, params, account, hash, refundKind)
      },
    })
    if (sponsor.subscribe) noteSubscribed(deps, sponsor.fpcAddress, sponsor.railId)
    deps.session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
    onStage?.("submitting")
    await bestEffort("unknown", markLinkRefunded(stores, params, account, txHash, refundKind))
  } catch (e) {
    throw await paylinkFailure(stores, operationId, e, submission, deps.wallet.node)
  } finally {
    submission.stop()
  }
  emitPaylinkStage(
    "refunded",
    flavor,
    deps,
    params.secret,
    rowAmount == null ? undefined : parseUnits(String(rowAmount), decimals),
    decimals,
  )
  return txHash
}
