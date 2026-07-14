/**
 * SIPA reclaim leg (plan U5) — the migration's final step: move the exited ERC20
 * from the stealth EOA into the v5 account by depositing it to the user's OWN
 * resolver-issued SIPA address, where the live discovery/relayer/claim pipeline
 * lands it. This is a self-initiated deposit (device == sender == recipient).
 *
 * Every collaborator is injected so the orchestration and its idempotency logic are
 * unit-testable without the resolver gateway, the SIPADepositStore, or a viem client.
 * The real wiring (MigrationMount) supplies them.
 *
 * Idempotency (KTD4): the reconcile is CHAIN-DERIVED — the reclaim transfer empties the
 * stealth EOA of the exited token, so "already sent" == the EOA no longer holds it. This
 * cannot be poisoned by a failed transfer or a mid-op kill (a store record seeded before a
 * failing transfer would falsely read as done). The resolved SIPA address is single-use and
 * resolve-fresh-per-call, so a retry after a failed transfer simply resolves a new address.
 * The store record is seeded AFTER the transfer, best-effort, only to give the UI an
 * immediate pending-deposit and feed the sync loop — the resolver's SIPANote + discovery
 * would create and claim it regardless.
 */

/** Store marker labelling the migration's reclaim deposit (its display name / feed identity). */
export const RECLAIM_WALLET_MARKER = "Migration reclaim"

export interface ReclaimViaSipaDeps {
  /** CCIP-resolve the user's own tag to a fresh single-use SIPA deposit address. */
  resolveOwnSipaAddress: () => Promise<string>
  /**
   * Reconcile: has the exited ERC20 already left the stealth EOA? Chain-derived (the EOA's
   * exited-token balance is zero), so it is true iff the transfer fired — never poisoned by a
   * failed transfer or a kill mid-op. At the reclaiming phase the exit funded the EOA, so a zero
   * balance unambiguously means the reclaim already went out (or there was nothing to reclaim).
   */
  reclaimAlreadySent: () => Promise<boolean>
  /** Seed a `broadcast`-phase store record for the resolved address (best-effort, post-transfer). */
  seedDepositRecord: (sipaAddress: string, amount: string) => Promise<void>
  /** Send the exited ERC20 from the stealth EOA to `to`. Returns the L1 tx hash. */
  transferFromStealthEoa: (to: string, amount: string) => Promise<string>
}

/** `reclaimed` — true once the reclaim transfer has fired (the stealth EOA no longer holds the token). */
export function isReclaimSent(deps: Pick<ReclaimViaSipaDeps, "reclaimAlreadySent">): Promise<boolean> {
  return deps.reclaimAlreadySent()
}

/**
 * `reclaim` — resolve the user's own SIPA address and transfer the exited amount from the stealth
 * EOA, THEN seed the tracking record. Transfer-before-seed so a failed transfer leaves no misleading
 * record; the seed is best-effort (the transfer already moved the money — discovery finishes the job).
 * The caller gates this on `isReclaimSent` being false (reconcile-before-send).
 */
export async function reclaimViaSipa(
  deps: ReclaimViaSipaDeps,
  amount: string,
): Promise<{ sipaAddress: string; txHash: string }> {
  const sipaAddress = await deps.resolveOwnSipaAddress()
  console.log(`[MigrationReclaim] resolved own SIPA address ${sipaAddress}; transferring…`)
  const txHash = await deps.transferFromStealthEoa(sipaAddress, amount)
  console.log(`[MigrationReclaim] reclaim transfer sent: ${txHash}`)
  try {
    await deps.seedDepositRecord(sipaAddress, amount)
  } catch (err) {
    // Non-fatal: the funds already moved; the resolver's SIPANote + discovery still create + claim it.
    console.warn("[MigrationReclaim] deposit-record seed failed (non-fatal):", err)
  }
  return { sipaAddress, txHash }
}
