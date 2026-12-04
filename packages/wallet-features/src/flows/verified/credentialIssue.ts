/**
 * `issue` for the session's account: one sponsored call on ClaimFPC's registered rail, sent
 * `from: NO_FROM`, so no passkey. The FPC subscription pays, folded into this tx when the account
 * has none yet.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  noteSubscribed,
  signerKitOf,
  trackSubmission,
  TxInFlightError,
  type ClaimSponsorDeps,
  type Page,
  type Session,
} from "@obsidion/front-core/headless"
import {
  RAIL_REGISTERED,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildCredentialIssue,
  claimFpcSponsoredFee,
  type CredentialProof,
} from "@obsidion/sdk"
import { flowCancelled } from "../../operations/flowCancelled"
import { runOperation, type OperationHandle, type RunSession } from "../../operations/operations"
import copy from "../../verified/verified.copy"
import type { VerifyPorts } from "./verifiedParts"
import { CREDENTIAL_FLOW } from "./verifyFlow"

/** Where `issue` goes: the verified bridge's credentials contract and policy, and zkPassport's registry. */
export interface IssueTarget {
  credentials: string
  policyId: number
  registry: string
}

/** What `issue` takes of the session: its signer, its Operations, its page and its sponsors. */
export type IssueSession = Pick<Session, "wallet" | "account" | "contractService"> &
  RunSession & { page: Pick<Page, "platform"> } & ClaimSponsorDeps["session"]

async function sendIssue(
  deps: ClaimSponsorDeps & { session: IssueSession },
  target: IssueTarget,
  proof: CredentialProof,
  op: OperationHandle,
) {
  const { operationId } = op
  const { wallet, account } = deps
  const user = account.getAddress()
  const { fpcAddress, fpcArtifact, railId, policy, subscribe } =
    await deps.session.page.sponsors.context(deps, RAIL_REGISTERED)
  const { innerCalls, capsules } = await buildCredentialIssue(
    wallet,
    {
      credentials: AztecAddress.fromStringUnsafe(target.credentials),
      registry: AztecAddress.fromStringUnsafe(target.registry),
    },
    user,
    target.policyId,
    proof,
  )
  // `issue` matches the rail's `ByAny` entry: no class witness.
  const common = {
    fpcAddress,
    fpcArtifact,
    railId,
    policy,
    user,
    innerCalls,
    classWitnesses: [],
    extraCapsules: capsules,
  }
  const payload = subscribe
    ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
    : await buildClaimSponsorPayload(common)
  const submission = trackSubmission(deps.session.page.prover.progress, operationId)
  try {
    // The credential note goes to the account, tagged by it, so this PXE finds it.
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [user],
      fee: claimFpcSponsoredFee(policy, innerCalls),
      operationId,
      onTxHash: op.sent,
    })
  } catch (e) {
    const inFlight = await submission.survived(wallet.node)
    if (inFlight) throw new TxInFlightError(inFlight, e)
    throw e
  } finally {
    submission.stop()
  }
  if (subscribe) noteSubscribed({ session: deps.session, account }, fpcAddress, railId)
}

/** The verify flow's `issue`, for the session's account at `target`. */
export const credentialIssue =
  (session: IssueSession, target: IssueTarget): VerifyPorts<CredentialProof>["issue"] =>
  (proof, operationId) =>
    runOperation(
      session,
      flowCancelled(session.page.platform),
      { operationId, flow: CREDENTIAL_FLOW, summary: copy.summary },
      async (op) => sendIssue({ session, ...(await signerKitOf(session)) }, target, proof, op),
    )
