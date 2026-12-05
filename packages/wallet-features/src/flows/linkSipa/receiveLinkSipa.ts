/**
 * An account receives a link SIPA: the link pays one of the account's own deposit addresses, and
 * the relayer sweeps that address to the balance as it sweeps any deposit. One sponsored
 * transaction carries the link's signed claim, with no passkey.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { WalletError } from "@obsidion/core/errors"
import {
  clearLinkSipa,
  linkFundingCalls,
  linkSipaDeployment,
  noteSubscribed,
  signerKitOf,
  trackSubmission,
  TxInFlightError,
  type ClaimSponsorDeps,
  type Page,
  type Service,
  type Session,
  type SipaDiscovery,
} from "@obsidion/front-core/headless"
import {
  RAIL_REGISTERED,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  decodeLinkSipaLink,
  linkSipaAddressOf,
  sponsoredAccounts,
  type LinkSipaLink,
} from "@obsidion/sdk"
import type { Address } from "viem"
import copy from "../../linkSipa/LinkSipaScreen/LinkSipaScreen.copy"
import { flowCancelled } from "../../operations/flowCancelled"
import { runOperation, type OperationHandle, type RunSession } from "../../operations/operations"
import type { SipaAddresses } from "../deposit/sipaAddresses"

/** What receiving a link takes of an account's session. */
export type ReceiveLinkSession = RunSession &
  ClaimSponsorDeps["session"] &
  Pick<Session, "wallet" | "account" | "contractService" | "identity"> & {
    sipaAddresses: Pick<SipaAddresses, "depositAddress"> | null
    sipaDiscovery: () => Service<SipaDiscovery>
    page: Pick<Page, "platform" | "chain" | "config" | "prover" | "now">
  }

/** The link's claim as its own operation: one per link, so a second tap sends nothing twice. */
export const linkSipaOperationId = (linkAddress: Address) =>
  `link_sipa_${linkAddress.toLowerCase()}`

/** Broadcast the link's payment to `target` on the account's sponsored rail. */
async function sendLinkPayment(
  session: ReceiveLinkSession,
  link: LinkSipaLink,
  target: Address,
  op: OperationHandle,
): Promise<void> {
  const deps = { session, ...(await signerKitOf(session)) }
  const { wallet, account } = deps
  const tuple = await session.page.chain.oxideTuple.read()
  const { broadcaster } = await session.sipaDiscovery().ready()
  const calls = await linkFundingCalls(session.page.chain.l1Client(), broadcaster, {
    ...linkSipaDeployment(tuple),
    chainId: BigInt(session.page.config.l1ChainId),
    link,
    target,
  })
  // Claimed, expired or empty since the page read it: there is nothing to send.
  if (calls.length === 0) throw new WalletError("paylink.alreadySpent")
  const sponsor = await session.page.sponsors.context(deps, RAIL_REGISTERED)
  const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
  const user = account.getAddress()
  const paying = sponsoredAccounts(sponsor, user)
  const innerCalls = (await Promise.all(calls.map((call) => call.request()))).flatMap(
    (payload) => payload.calls,
  )
  // The broadcast matches the rail's `ByAny` entry: no class witness.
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
  const submission = trackSubmission(session.page.prover.progress, op.operationId)
  try {
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: paying.scopes,
      fee: claimFpcSponsoredFee(policy, innerCalls),
      operationId: op.operationId,
      // The operation is this tx's only record: one that did not save the hash sends nothing.
      onTxHash: op.sent,
    })
  } catch (e) {
    const inFlight = await submission.survived(wallet.node)
    if (inFlight) throw new TxInFlightError(inFlight, e)
    throw e
  } finally {
    submission.stop()
  }
  if (subscribe) noteSubscribed({ session, account }, fpcAddress, railId)
}

/**
 * Receive the link of `fragment` into the session's account. Resolves once the link's payment is
 * broadcast: the relayer then moves the money to a deposit address and sweeps it, and the deposit
 * shows in Activity when it arrives. The tab's stash of this link is cleared.
 */
export async function receiveLinkSipa(
  session: ReceiveLinkSession,
  fragment: string,
): Promise<void> {
  const link = decodeLinkSipaLink(fragment)
  const tag = session.identity.get().value?.handle
  if (!link || !session.sipaAddresses || !tag) throw new WalletError("wallet.notReady")
  const tuple = await session.page.chain.oxideTuple.read()
  const linkAddress = linkSipaAddressOf(linkSipaDeployment(tuple).factory, link)
  const deposit = await session.sipaAddresses.depositAddress(tag)
  try {
    await deposit.publish?.()
  } catch (e) {
    // Deferred, not failed: the address still owes its broadcast, as one the deposit screen shows
    // does, and the relayer sweeps it once that lands. Any other failure stops before money moves.
    if (!(e instanceof WalletError && e.code === "registration.pending")) throw e
  }
  try {
    await runOperation(
      session,
      flowCancelled(session.page.platform),
      { operationId: linkSipaOperationId(linkAddress), flow: "deposit", summary: copy.operation },
      (op) => sendLinkPayment(session, link, deposit.address, op),
    )
  } catch (e) {
    // Sent and not yet included: the chain settles the operation.
    if (!(e instanceof TxInFlightError)) throw e
  }
  clearLinkSipa(session.page.platform.storage.tabStash, fragment)
}
