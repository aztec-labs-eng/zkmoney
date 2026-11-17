/**
 * The note a claim reads before its proof. A note the link was not made for is the link's claim's
 * final failure, so the claim's payload goes on before the refusal throws.
 */
export async function claimNote(
  op: OperationHandle,
  deps: ReadyPaylinkDeps,
  params: PaylinkParams,
  read: Promise<PaylinkNoteView | undefined>,
): Promise<PaylinkNoteView | undefined> {
  try {
    return await read
  } catch (e) {
    if (e instanceof WalletError && e.code === "paylink.termsMismatch")
      await startPayout(op, deps, "paylink-claim", params, undefined)
    throw e
  }
}

/** Resolves to the claim tx hash. */
async function claimSponsoredLinkFlow(
  op: OperationHandle,
  input: SponsoredPaylinkDeps,
  fragment: string,
  prepare: ReturnType<typeof deadline>,
  onStage?: (stage: CreateStage) => void,
  zkProof?: { vkey: string[]; proof: string[]; public_inputs: string[] },
  opts?: ClaimSponsoredLinkOptions,
): Promise<string> {
  onStage?.("building")
  const deps = await readyPaylinkDeps(input)
  const stores = deps.session
  const svc = service(deps)
  const params = decodePaylinkInline(fragment)
  const isEmail = params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail
  if (isEmail && !zkProof) {
    throw new Error("This link is locked to an email — sign in first to prove ownership")
  }
  // The operation's row is up already; the note read fills it in. The payload names the link, so
  // every failure after it, the voucher's refusal included, is the link's claim's.
  const note = await claimNote(op, deps, params, prepare.within(readPaylinkNote(svc, params)))
  const flavor: LinkFlavor = isEmail ? "email" : "direct"
  const decimals = tokenDecimalsForNetwork(input.session.page.config.network)
  op.describe(linkSummary(note && formatUnits(note.amount, decimals)))
  const { operationId } = op
  await startPayout(
    op,
    deps,
    "paylink-claim",
    params,
    note && { atomic: note.amount, human: Number(formatUnits(note.amount, decimals)) },
  )
  const [{ sponsor, voucherRail }] = await prepare.within(
    Promise.all([
      claimRail(deps, params, Boolean(opts?.fundRegistration)),
      isEmail
        ? deps.contractService.registerContractWithName(DEFAULT_CONTRACTS.oidcKeyRegistry)
        : undefined,
    ]),
  )
  onStage?.("proving")
  let txHash: string
  let burn: Awaited<ReturnType<typeof seedRegistrationBurn>> | undefined
  let publish: Awaited<ReturnType<typeof registrationPublish>> | undefined
  const submission = trackSubmission(deps.session.page.prover.progress, operationId)
  try {
    const slice = await prepare.within(
      registrationSlice(deps, note?.amount, Boolean(opts?.fundRegistration)),
    )
    const batched = opts?.batchRegistrationBroadcast ?? CLAIM_BATCHES_REGISTRATION_BROADCAST
    publish = slice?.unpublished
      ? await prepare.within(registrationPublish(deps, slice.unpublished, batched))
      : undefined
    // What follows sends, and is never cut short.
    prepare.clear()
    // The address the burn pays is published before the burn, by the batch or on its own.
    if (publish && !publish.calls) {
      await publish.alone()
      publish = undefined
    }
    burn = slice ? await seedRegistrationBurn(deps, params, slice, operationId) : undefined
    const send = (broadcasts?: ContractFunctionInteraction[]) =>
      svc.claimSponsoredPaylink(params, sponsor, {
        operationId,
        // The claim's operation and the burn riding it hold the hash, in one write, before the
        // node takes it.
        onTxHash: async (hash) => {
          await writing(stores, async (w) => {
            if (!(await stores.operations.apply(operationId, { type: "sent", txHash: hash }, w)))
              throw new WalletError("invariant", "paylink claim: no record for its hash")
            await burn?.stamp(hash, w)
          })
        },
        ...(isEmail ? { zkProof } : {}),
        ...(voucherRail
          ? {
              voucher: {
                railId: voucherRail.railId,
                // Same-batch SIPA burn when this claim is paying for a pending registration.
                ...(slice ? { withdraw: burnArgs(slice) } : {}),
              },
            }
          : slice
          ? { withdraw: burnArgs(slice) }
          : {}),
        ...(broadcasts ? { broadcasts } : {}),
      })
    try {
      try {
        txHash = await send(publish?.calls)
      } catch (err) {
        if (!publish || !(err instanceof ClaimBatchFullError)) throw err
        // A batch with no room for the broadcast: it goes first, on its own, and the burn after.
        await publish.alone()
        publish = undefined
        txHash = await send()
      }
    } catch (err) {
      // A batch that went out is a claim that went out: the burn's record keeps its hash, and the
      // chain settles both.
      const broadcast = burn ? await burn.recover(err) : null
      if (!broadcast) throw err
      await publish?.inFlight(broadcast)
      throw new TxInFlightError(broadcast, err)
    }
    await publish?.landed()
    await burn?.mined(txHash)
    if (sponsor.subscribe) noteSubscribed(deps, sponsor.fpcAddress, sponsor.railId)
    deps.session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
    onStage?.("submitting")
    await bestEffort(
      "unknown",
      markLinkClaimed(stores, params, deps.account.getAddress().toString()),
    )
  } catch (e) {
    if (e instanceof TxInFlightError) throw e
    throw await paylinkFailure(stores, operationId, e, submission, deps.wallet.node)
  } finally {
    submission.stop()
  }
  emitPaylinkStage("claimed", flavor, deps, params.secret, note?.amount, decimals)
  return txHash
}
