/**
 * What the session gives the Task that requests releases: the sponsored batch on the account's
 * registered rail, and the finalization data of a burn whose record keeps none.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { TxHash } from "@aztec-labs/aztec.js/tx"
import {
  RAIL_REGISTERED,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSponsoredRelays,
  computeWithdrawalId,
  nextOperationId,
  recoverBurnWithdrawals,
  type ClaimSponsorContext,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import {
  WalletError,
  batchAllowance,
  coveredRelays,
  noteSubscribed,
  relayQuoteReads,
  releaseRelay,
  trackSubmission,
  type OwedRelease,
  type Page,
  type ReleaseBatch,
  type SponsorParts,
} from "@obsidion/front-core/headless"
import { flowCancelled } from "../../operations/flowCancelled"
import { runBackgroundOperation, type RunSession } from "../../operations/operations"
import { burnOwner } from "./burnOwner"

/** The services a batch is built and sent with. */
export interface ReleaseRequester {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
}

/**
 * The finalization data of a burn whose record keeps none, from its owner's recovery events: one
 * read of the PXE and one of the node. Undefined while they do not hold the withdrawal. `recover`
 * is the chain read, which tests replace.
 */
export async function recoveredFinalizationData(
  { wallet, account }: Pick<ReleaseRequester, "wallet" | "account">,
  { record, deployment }: Pick<OwedRelease, "record" | "deployment">,
  recover = recoverBurnWithdrawals,
): Promise<OwedRelease["finalizationData"] | undefined> {
  const txHash = TxHash.fromString(record.l2TxHash)
  const withdrawals = await recover({
    wallet,
    node: wallet.node,
    portal: deployment.domain,
    owner: burnOwner(record, account),
    txHash,
  })
  return withdrawals.find(
    ({ messageHash }) =>
      computeWithdrawalId(txHash, messageHash).toString() === record.withdrawalId,
  )?.finalizationData
}

/** The session a batch is sent in: what pays for it, and its Operations. */
export type ReleaseSession = SponsorParts & RunSession & { page: Pick<Page, "platform"> }

/**
 * The batch that requests the releases of the `burns` that the allowance covers: only the FPC's
 * relay calls, charged their sum, sent as a background Operation of its own. Undefined where it
 * covers none, and while the account is not registered: it has no rail to request on.
 */
export async function planReleaseRequests(
  session: ReleaseSession,
  { wallet, account, contractService }: ReleaseRequester,
  burns: readonly OwedRelease[],
): Promise<ReleaseBatch | undefined> {
  const { page } = session
  let sponsor: ClaimSponsorContext
  try {
    sponsor = await page.sponsors.context(
      { session, wallet, account, contractService },
      RAIL_REGISTERED,
    )
  } catch (err) {
    if (!(err instanceof WalletError && err.code === "registration.pending")) throw err
    return undefined
  }
  const allowance = await batchAllowance({ wallet, account }, sponsor)
  const priced = await buildSponsoredRelays(
    wallet,
    relayQuoteReads(page.chain),
    sponsor,
    burns.map(releaseRelay),
  )
  const requested = coveredRelays(allowance, priced)
  if (requested.kept.length === 0) return undefined
  const { fpcAddress, fpcArtifact, railId, subscribe } = sponsor
  const user = account.getAddress()
  const payer = sponsor.payer ?? user
  const operationId = nextOperationId("withdraw")
  return {
    operationId,
    burns: requested.kept.map((i) => burns[i]!),
    requests: requested.requests,
    async send(onTxHash) {
      const common = {
        fpcAddress,
        fpcArtifact,
        railId,
        user: payer,
        innerCalls: requested.calls,
        charge: requested.charge,
      }
      const payload = subscribe
        ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
        : await buildClaimSponsorPayload(common)
      const mined = await runBackgroundOperation(
        session,
        flowCancelled(page.platform),
        { operationId, flow: "withdraw", summary: "Release request" },
        async (op) => {
          const submission = trackSubmission(page.prover.progress, operationId)
          try {
            // NO_FROM: the entrypoint's allowance is the eligibility. Resolves once mined.
            await wallet.sendTx(payload, {
              from: NO_FROM,
              sendMessagesAs: user,
              additionalScopes: payer.equals(user) ? [user] : [payer, user],
              operationId,
              onTxHash,
            })
            return true
          } catch (err) {
            // A batch that may still land is the chain's to settle: failed, it would be sent again.
            const inFlight = await submission.survived(wallet.node)
            if (!inFlight) throw err
            op.leaveToChain(inFlight)
            return false
          } finally {
            submission.stop()
          }
        },
      )
      if (!mined) return
      if (subscribe) noteSubscribed({ session, account }, sponsor)
      session.oweFpcRefuel({ address: fpcAddress, artifact: fpcArtifact })
    },
  }
}
