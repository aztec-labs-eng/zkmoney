/** A sponsored transaction with no passkey: the write that begins it, and the send. */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { WalletError } from "@obsidion/core/errors"
import {
  loadRecords,
  noteSubscribed,
  trackSubmission,
  TxInFlightError,
  type ClaimSponsorDeps,
  type Operations,
  type Page,
  type Session,
  type Write,
} from "@obsidion/front-core/headless"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  RAIL_REGISTERED,
  sponsoredAccounts,
  type ClaimSponsorContext,
} from "@obsidion/sdk"
import type { BegunOptions, OperationHandle, OperationInput } from "../../operations/operations"

/** The sponsor's deps, with the prover the tx reports its progress to. */
export type SponsoredDeps = ClaimSponsorDeps & { session: { page: Pick<Page, "prover"> } }

/** A Task's publish: it waits behind the user's transactions, and the bell never lists it. */
export const BY_TASK: BegunOptions = { background: true }

/**
 * Commits `save`, a link record's next version, and begins `input`, its publish, in one write. The
 * publish is handed off at once: no screen waits on it, so the bell reports how a user's ends, and a
 * tab that closes before it proves fails it rather than dropping it, so its owner publishes it
 * again. A Task's publish is `background`: the bell never lists it, and `runBegunOperation` sends
 * it behind the user's transactions. When `save` resolves false, another save took the version
 * first, and nothing commits.
 */
export async function beginPublish(
  session: Pick<Session, "db" | "operations"> & { page: Pick<Page, "now"> },
  input: OperationInput,
  save: (w: Write) => Promise<boolean>,
  { background = false }: BegunOptions = {},
): Promise<void> {
  const { db, operations, page } = session
  const at = page.now()
  // Opened outside the write: each store opens through a write of its own.
  await loadRecords(operations.view)
  try {
    await db.write(async (w) => {
      if (!(await save(w)))
        throw new WalletError("unknown", `${input.operationId}: its version was saved first`)
      await operations.begin(background ? { ...input, background } : input, at, w)
      await operations.apply(input.operationId, { type: "handedOff", at }, w)
    })
  } catch (e) {
    // Never saved: this page runs nothing under it.
    operations.release(input.operationId)
    throw e
  }
}

/** What a sponsored send tells its Operation: its hash, saved before the node takes the tx. */
export type SponsoredOp = Pick<OperationHandle, "operationId" | "sent">

/**
 * Sends `interactions` in one tx, with no passkey. The account's FPC subscription pays, folded into
 * this tx when the account has none yet. `scopes` are the other keys the calls read notes of.
 */
export async function sendSponsored(
  deps: SponsoredDeps,
  interactions: readonly ContractFunctionInteraction[],
  op: SponsoredOp,
  scopes: readonly AztecAddress[] = [],
): Promise<void> {
  const { wallet, account, session } = deps
  const { page } = session
  const user = account.getAddress()
  await page.sponsors.messaging(user.toString(), async () => {
    const sponsor = await page.sponsors.context(deps, RAIL_REGISTERED)
    await sendSponsoredBy({ wallet, page }, sponsor, user, interactions, op, scopes)
    if (sponsor.subscribe) noteSubscribed({ session, account }, sponsor.fpcAddress, sponsor.railId)
  })
}

/** Sends `interactions` in one tx from `user`, which `sponsor` pays for. */
export async function sendSponsoredBy(
  { wallet, page }: Pick<SponsoredDeps, "wallet"> & { page: Pick<Page, "prover"> },
  sponsor: ClaimSponsorContext,
  user: AztecAddress,
  interactions: readonly ContractFunctionInteraction[],
  op: SponsoredOp,
  scopes: readonly AztecAddress[] = [],
): Promise<void> {
  const { operationId } = op
  const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
  const paying = sponsoredAccounts(sponsor, user)
  const innerCalls = (await Promise.all(interactions.map((i) => i.request()))).flatMap(
    (r) => r.calls,
  )
  // Each call here matches the rail's `ByAny` entry: no class witness.
  const common = {
    fpcAddress,
    fpcArtifact,
    railId,
    policy,
    ...paying.args,
    innerCalls,
    classWitnesses: [],
  }
  const payload = subscribe
    ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
    : await buildClaimSponsorPayload(common)
  const submission = trackSubmission(page.prover.progress, operationId)
  try {
    // The acting account tags the tx, so the FPC's refreshed SubscriptionNote stays discoverable.
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [...paying.scopes, ...scopes],
      fee: claimFpcSponsoredFee(policy, innerCalls),
      operationId,
      // The operation is this tx's only record: one that did not save the hash sends nothing.
      onTxHash: op.sent,
    })
  } catch (e) {
    const inFlight = await submission.survived(wallet.node)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    if (inFlight) throw new TxInFlightError(inFlight, e)
    throw e
  } finally {
    submission.stop()
  }
}

/** Resolves once the chain settles a sent operation; rejects once it fails. */
export function chainOutcome(operations: Operations, operationId: string): Promise<void> {
  const { view } = operations
  return new Promise((resolve, reject) => {
    const check = () => {
      const record = view.get().records.find((r) => r.operationId === operationId)
      if (record?.state === "settled") resolve()
      else if (!record || record.state === "failed")
        reject(new WalletError("tx.failed", record?.failure?.code ?? record?.cause ?? "dropped"))
      else return
      off()
    }
    const off = view.subscribe(check)
    check()
  })
}
