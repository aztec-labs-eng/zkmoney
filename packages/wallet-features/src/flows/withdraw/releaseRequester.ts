/**
 * What the session gives the Task that requests releases: the sponsored batch on the account's
 * registered rail, and a rebuilt record's finalization data.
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
  noteSubscribed,
  releaseAllowance,
  releaseRelay,
  type OwedRelease,
  type Prover,
  type ReleaseBatch,
  type SponsorParts,
} from "@obsidion/front-core/headless"

/** The services a batch is built and sent with. */
export interface ReleaseRequester {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
}

/**
 * The finalization data of a rebuilt record's burn, from the account's recovery events: one read of
 * the PXE and one of the node. Undefined while they do not hold the withdrawal. `recover` is the
 * chain read, which tests replace.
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
    owner: account.getAddress(),
    txHash,
  })
  return withdrawals.find(
    ({ messageHash }) =>
      computeWithdrawalId(txHash, messageHash).toString() === record.withdrawalId,
  )?.finalizationData
}

/**
 * The batch that requests the releases of `burns`: only the FPC's relay calls, charged their sum.
 * Undefined while the account is not registered: it has no rail to request on.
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
  const requested = await buildSponsoredRelays(
    wallet,
    page.chain.l1Client(),
    sponsor,
    burns.map(releaseRelay),
  )
  const { fpcAddress, fpcArtifact, railId, subscribe } = sponsor
  const user = account.getAddress()
  const payer = sponsor.payer ?? user
  return {
    requests: requested.requests,
    allowance: await releaseAllowance({ wallet, account }, sponsor),
    async send(onTxHash) {
      const common = {
        fpcAddress,
        fpcArtifact,
        railId,
        user: payer,
        innerCalls: [...requested.calls],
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
