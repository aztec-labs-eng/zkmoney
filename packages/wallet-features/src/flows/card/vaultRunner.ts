import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { WalletError } from "@obsidion/core/errors"
import {
  RAIL_REGISTERED,
  authorizeSponsoredBatch,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  chainInfoFields,
  claimFpcSponsoredFee,
  registerSponsorFpc,
  sponsoredAccounts,
} from "@obsidion/sdk"
import {
  noteSubscribed,
  trackSubmission,
  TxInFlightError,
  type AccountKit,
  type Page,
  type Session,
  type SponsorParts,
} from "@obsidion/front-core/headless"
import type { VaultTxLabel, VaultTxRunner } from "@obsidion/card/vaultClient"
import { runOperation } from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import { nextOperationId } from "@obsidion/sdk"

/** The session a card transaction runs in: its sponsor parts and the front's page. */
export type CardRunSession = Session &
  SponsorParts & { page: Page; auth: { getSecretKey(): Promise<Fr | undefined> } }

const SUMMARY: Readonly<Record<VaultTxLabel, string>> = {
  deploy: "Creating your card vault",
  addCard: "Adding your card",
  setCaps: "Saving spending limits",
  withdraw: "Withdrawing from your card vault",
  requestExit: "Requesting a withdrawal",
  completeExit: "Completing your withdrawal",
  changeController: "Changing your vault's controller",
}

/**
 * Sends a Vault call as the user, paid by the account's ClaimFPC subscription like the wallet's
 * other sponsored calls. The FPC dispatches the call, so the user signs one intent per call with the
 * passkey, as a sponsored token send does. The Vault's controller functions must accept that
 * authorization (an authwit from the controller). The call runs as an Operation, so the bell lists
 * it and the tab warns before it closes.
 */
export function openVaultRunner(session: CardRunSession, kit: AccountKit): VaultTxRunner {
  return {
    run(payload, label) {
      const operationId = nextOperationId("send")
      return runOperation(
        session,
        flowCancelled(session.page.platform),
        { operationId, flow: "card", summary: SUMMARY[label] },
        async (op) => {
          const { wallet, account, contractService } = kit
          const user = account.getAddress()
          const sponsor = await session.page.sponsors.context({ ...kit, session }, RAIL_REGISTERED)
          const fpcArtifact = await registerSponsorFpc(wallet, sponsor)
          const paying = sponsoredAccounts(sponsor, user)
          const info = await chainInfoFields(wallet)
          const innerCalls = payload.calls
          const intents = await Promise.all(
            innerCalls.map((call) =>
              computeAuthWitMessageHash({ caller: sponsor.fpcAddress, call }, info),
            ),
          )
          const authorized = await authorizeSponsoredBatch(
            wallet,
            contractService,
            sponsor,
            user,
            account.getAuthProvider(),
            intents,
            info,
          )
          const common = {
            fpcAddress: sponsor.fpcAddress,
            fpcArtifact,
            railId: sponsor.railId,
            policy: sponsor.policy,
            ...paying.args,
            innerCalls,
            classWitnesses: [],
            extraCapsules: payload.capsules,
            ...authorized,
          }
          const sponsored = sponsor.subscribe
            ? await buildClaimSubscribePayload({ ...common, gate: sponsor.subscribe.gate })
            : await buildClaimSponsorPayload(common)
          const submission = trackSubmission(session.page.prover.progress, operationId)
          try {
            const sent = await wallet.sendTx(sponsored, {
              from: NO_FROM,
              sendMessagesAs: user,
              additionalScopes: paying.scopes,
              fee: claimFpcSponsoredFee(sponsor.policy, innerCalls),
              operationId,
              kind: "send",
              onTxHash: op.sent,
            })
            const txHash = (
              sent as { receipt?: { txHash?: { toString(): string } } }
            ).receipt?.txHash?.toString()
            if (!txHash) throw new WalletError("tx.failed", "no tx hash")
            if (sponsor.subscribe)
              noteSubscribed({ session, account }, sponsor.fpcAddress, sponsor.railId)
            return { txHash }
          } catch (err) {
            const inFlight = await submission.survived(wallet.node)
            // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
            if (inFlight) throw new TxInFlightError(inFlight, err)
            throw err
          } finally {
            submission.stop()
          }
        },
        (r) => r.txHash,
      )
    },
  }
}
