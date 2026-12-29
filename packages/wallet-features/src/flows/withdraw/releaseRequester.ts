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
  releaseRelay,
  spendableNow,
  type OwedRelease,
  type Prover,
  type ReleaseBatch,
  type SponsorParts,
} from "@obsidion/front-core/headless"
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

/**
 * The batch that requests the releases of the `burns` that the allowance covers: only the FPC's
 * relay calls, charged their sum. Undefined where it covers none, and while the account is not
 * registered: it has no rail to request on.
 */
export async function planReleaseRequests(
  session: SponsorParts & { page: { prover: Pick<Prover, "runBackground"> } },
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
    page.chain.l1Client(),
    sponsor,
    burns.map(releaseRelay),
    spendableNow(allowance),
  )
  const requested = coveredRelays(allowance, priced)
  if (requested.kept.length === 0) return undefined
  const { fpcAddress, fpcArtifact, railId, subscribe } = sponsor
  const user = account.getAddress()
  const payer = sponsor.payer ?? user
  return {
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
      // NO_FROM: the entrypoint's allowance is the eligibility. Resolves once mined.
      await page.prover.runBackground(() =>
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user,
          additionalScopes: payer.equals(user) ? [user] : [payer, user],
          onTxHash,
        }),
      )
      if (subscribe) noteSubscribed({ session, account }, sponsor)
      session.oweFpcRefuel({ address: fpcAddress, artifact: fpcArtifact })
    },
  }
}
