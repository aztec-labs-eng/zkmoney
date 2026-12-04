/**
 * The verified Task's sends: each step's calls on ClaimFPC's registered rail, sent `from: NO_FROM`,
 * so no passkey. The address is derived again before each step, and a step is sent only for the
 * address the record holds.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Address } from "viem"
import type { VerifiedRoutes } from "@obsidion/core/oxide"
import {
  RAIL_REGISTERED,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildVerifiedAuthorization,
  buildVerifiedSweepBroadcast,
  buildVerifiedSweepOperation,
  claimFpcSponsoredFee,
  depositAuthContract,
  OxideSipaIntent,
  prepareVerifiedSipa,
  sipaFactoryOf,
  type ObsidionWallet,
  type VerifiedAuthorizeCall,
} from "@obsidion/sdk"
import {
  balanceMovingNow,
  BROADCAST_WAIT_MS,
  broadcastDeferredError,
  getOxideToken,
  noteSubscribed,
  requireTupleField,
  trackSubmission,
  TxInFlightError,
  verifiedSipaSet,
  WalletError,
  type Page,
  type Service,
  type Session,
  type SipaDeposit,
  type SipaDiscovery,
  type SipaKeys,
  type SponsorParts,
} from "@obsidion/front-core/headless"
import type { VerifiedAttempt, VerifiedSends } from "./verifiedAddresses"

/** What the sends take of the session: its sponsors, contracts, backup moves and broadcaster. */
export type VerifiedSendSession = SponsorParts &
  Pick<Session, "contractService" | "backupRotations"> & {
    page: Pick<Page, "prover">
    sipaDiscovery: () => Service<SipaDiscovery>
  }

/** The verified Task's sends for `keys`' account over `wallet`. */
export const verifiedSends =
  (session: VerifiedSendSession) =>
  (wallet: ObsidionWallet, keys: SipaKeys): VerifiedSends => {
    /**
     * The record's address, derived again on the verified factory. A step for any other address
     * would authorize or sweep one the user does not hold.
     */
    const verifiedSipa = async (record: SipaDeposit, routes: VerifiedRoutes) => {
      const sipa = await prepareVerifiedSipa(session.page.chain.l1Client(), {
        factory: sipaFactoryOf(verifiedSipaSet(routes), OxideSipaIntent.Deposit),
        user: AztecAddress.fromStringUnsafe(record.recipientL2Address),
        salt: Fr.fromHexString(record.messageSecret),
        recoveryAccount: EthAddress.fromString(keys.recoveryAccount),
      })
      if (sipa.sipa.toLowerCase() !== record.sipaAddress.toLowerCase())
        throw new WalletError("deposit.addressRetired", record.sipaAddress)
      return sipa
    }

    /**
     * The sponsored send that `credentialIssue`, `announceCode` and `slotExecutor` each hold too.
     * The payer's subscription pays, folded into this tx when there is none yet.
     */
    const sendSponsored = async (
      innerCalls: VerifiedAuthorizeCall["innerCalls"],
      attempt: VerifiedAttempt,
    ) => {
      // The send pays with the note a backup passkey's balance move spends.
      if (await balanceMovingNow(session.backupRotations, keys.recipient.toString()))
        throw broadcastDeferredError(session.page.now() + BROADCAST_WAIT_MS, "balanceMove")
      const contractService = await session.contractService.ready()
      const deps = { session, wallet, account: keys.account, contractService }
      const sponsor = await session.page.sponsors.context(deps, RAIL_REGISTERED)
      const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
      const user = keys.recipient
      const payer = sponsor.payer ?? user
      const common = {
        fpcAddress,
        fpcArtifact,
        railId,
        policy,
        user: payer,
        innerCalls,
        classWitnesses: [],
      }
      const payload = subscribe
        ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
        : await buildClaimSponsorPayload(common)
      const { operationId } = attempt
      const submission = trackSubmission(session.page.prover.progress, operationId)
      try {
        await wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user,
          additionalScopes: payer.equals(user) ? [user] : [payer, user],
          fee: claimFpcSponsoredFee(policy, innerCalls),
          operationId,
          onTxHash: attempt.onTxHash,
        })
      } catch (e) {
        const inFlight = await submission.survived(wallet.node)
        if (inFlight) throw new TxInFlightError(inFlight, e)
        throw e
      } finally {
        submission.stop()
      }
      if (subscribe) noteSubscribed(deps, fpcAddress, railId)
      session.oweFpcRefuel({ address: fpcAddress, artifact: fpcArtifact })
    }

    return {
      async authorize(record, routes, deadline, attempt) {
        const { verification, portal } = routes.bridge
        const sipa = await verifiedSipa(record, routes)
        const depositAuth = await depositAuthContract(
          wallet,
          AztecAddress.fromStringUnsafe(verification.depositAuth),
        )
        // The credential note is the account's, so the PXE reads it in the account's scope.
        const { innerCalls, authorization } = await buildVerifiedAuthorization(
          depositAuth,
          {
            user: keys.recipient,
            portal: EthAddress.fromString(portal),
            depositor: EthAddress.fromString(sipa.sipa),
            salt: Fr.fromHexString(record.messageSecret),
            tier: verification.tier,
            held: verification.tier,
            deadline: BigInt(deadline),
          },
          { from: NO_FROM },
        )
        await sendSponsored(innerCalls, {
          operationId: attempt.operationId,
          onTxHash: (txHash) => attempt.onTxHash(txHash, authorization.maxAmount),
        })
      },
      async broadcast(record, routes, { sent, witness, notify }, attempt) {
        const set = verifiedSipaSet(routes)
        const sipa = await verifiedSipa(record, routes)
        const operation = buildVerifiedSweepOperation({
          sipa,
          sent,
          witness: witness.witness,
          token: routes.bridge.underlying as Address,
          operationExecutor: requireTupleField(set, "operationExecutor") as Address,
        })
        const [{ broadcaster }, contractService] = await Promise.all([
          session.sipaDiscovery().ready(),
          session.contractService.ready(),
        ])
        // The event rides the verified token, where this wallet reads the address's `SIPA` events.
        const token =
          notify && (await getOxideToken(wallet, contractService, routes.bridge.l2Token))
        const interactions = buildVerifiedSweepBroadcast({
          broadcaster,
          operation,
          ...(token && {
            notify: {
              token,
              sipa,
              recipient: AztecAddress.fromStringUnsafe(record.recipientL2Address),
              salt: Fr.fromHexString(record.messageSecret),
            },
          }),
        })
        const innerCalls = (await Promise.all(interactions.map((call) => call.request()))).flatMap(
          (payload) => payload.calls,
        )
        await sendSponsored(innerCalls, attempt)
      },
    }
  }
