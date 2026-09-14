import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useState, useEffect, useCallback } from "react"
import {
  QueueStatus,
  PaylinkActionEnum,
  PaylinkService,
  ContractService,
  PaylinkParams,
  DEFAULT_CONTRACTS,
  Network,
  tokenDecimalsForNetwork,
  SubmittedPendingRecordPersistError,
  isPaylinkPreDispatchAbortError,
} from "@obsidion/sdk"
import type { PaylinkInitParams, ClaimInput, ContractName } from "@obsidion/sdk"
import { reconcilePostSubmitFailure } from "./reconcilePostSubmitFailure"
import { claimRowAmount, patchClaimRowMemo, readPaylinkNote } from "./readPaylinkNote"
import { selectWalletAsset } from "../utils/tokenIdentity"
import {
  TxLifecycleService,
  TransactionStorage,
  isRefundInFlight,
  markRefundInFlight,
  clearRefundInFlight,
  isPaylinkAlreadySpentRevert,
  PAYLINK_ALREADY_SPENT_MESSAGE,
  getPaylinkServiceFactory,
  paylinkWindows,
} from "src/core"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useOidcKeyRegistryContext,
} from "src/contexts"
import { Asset, PaylinkTransaction } from "src/types"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import { parseEscrowAmount } from "../utils/escrowAmount"
import { logger } from "src/utils/logger"

export interface PaylinkResult {
  success: boolean
  error?: string
  txHash?: string
  paymentLink?: string
  queueId?: string
  paylinkParams?: PaylinkParams
  /**
   * Typed flag for any POST-SUBMIT create failure — the
   * `SubmittedPendingRecordPersistError` pending-record path OR a later
   * patch/link-generation step that throws after the deploy tx is on-chain.
   * Callers MUST treat it as a non-retryable submitted state (re-tapping
   * would double-escrow). Distinct from `success: false` with a generic
   * error string (pre-submit).
   */
  submittedTrackingFailed?: boolean
}

export interface PaylinkClaimResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
}

export interface PaylinkRefundResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
}

/**
 * Generalized paylink hook — supports both direct and email paylink types.
 * For direct paylinks, no identity verification or registry is needed.
 */
export const usePaylink = () => {
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const { tokenService, teeSigner, assets, activeTokenAddress } = useAssetContext()
  const paylinkRegistry = useOidcKeyRegistryContext()
  const [paylinkService, setPaylinkService] = useState<PaylinkService | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [currentQueueId, setCurrentQueueId] = useState<string | null>(null)

  const txLifecycleService = TxLifecycleService.getInstance()

  useEffect(() => {
    const initService = async () => {
      if (!obsidionWallet || !tokenService || !obsidionAccount) return

      try {
        // Generation seam: a v4-canonical device constructs the v4-origin
        // PaylinkService (see setPaylinkServiceFactory).
        const factory = getPaylinkServiceFactory()
        const service = factory
          ? await factory({
              wallet: obsidionWallet,
              sender: obsidionAccount,
              tokenService,
              contractService: ContractService.getInstance(),
              registryAddress: paylinkRegistry.oidcKeyRegistryAddress ?? undefined,
            })
          : new PaylinkService(
              obsidionWallet,
              obsidionAccount,
              tokenService,
              ContractService.getInstance(),
              paylinkRegistry.oidcKeyRegistryAddress ?? undefined,
            )

        await new Promise((resolve) => setTimeout(resolve, 100))
        setPaylinkService(service)
      } catch (error) {
        logger.error("Error initializing PaylinkService:", error)
      }
    }

    initService()
  }, [obsidionWallet, tokenService, obsidionAccount, paylinkRegistry.oidcKeyRegistryAddress])

  // Fan the TEE signer from `AssetContext` into the local `PaylinkService`.
  // `useAsset` owns the single connect call (background, off the asset-
  // bootstrap critical path) and exposes the result through `AssetContext`;
  // this effect mirrors `tokenService.setTeeSigner` for paylink.
  //
  // We call `setTeeSigner(teeSigner)` whenever either changes — including
  // when `teeSigner` transitions BACK to `undefined` after a config switch
  // (account / network / portal change in `useAsset`'s cleanup). The
  // `ServiceBase.setTeeSigner(undefined)` clear path is what guards
  // against a stale signer lingering on PaylinkService.
  useEffect(() => {
    if (!paylinkService) return
    paylinkService.setTeeSigner(teeSigner)
  }, [paylinkService, teeSigner])

  const matchesEmailPayment =
    (payToEmailSecret: string, obsidionAccountAddress: string) => (tx: any) =>
      "emailPaymentAction" in tx &&
      tx.emailPaymentAction === "Pay To Email" &&
      "payToEmailSecret" in tx &&
      tx.payToEmailSecret === payToEmailSecret &&
      "obsidionAccountAddress" in tx &&
      tx.obsidionAccountAddress === obsidionAccountAddress

  const markTransactionAsClaimed = useCallback(
    async (payToEmailSecret: string, obsidionAccountAddress: string): Promise<boolean> => {
      try {
        return await TransactionStorage.get().updateTransaction(
          matchesEmailPayment(payToEmailSecret, obsidionAccountAddress),
          (tx) => {
            const emailTx = tx as PaylinkTransaction
            emailTx.isClaimed = true
            emailTx.paylink = undefined
          },
        )
      } catch (error) {
        logger.error("[usePaylink] Error marking transaction as claimed:", error)
        return false
      }
    },
    [],
  )

  const markTransactionAsRefunded = useCallback(
    async (payToEmailSecret: string, obsidionAccountAddress: string): Promise<boolean> => {
      try {
        return await TransactionStorage.get().updateTransaction(
          matchesEmailPayment(payToEmailSecret, obsidionAccountAddress),
          (tx) => {
            const emailTx = tx as PaylinkTransaction
            emailTx.isRefunded = true
            emailTx.paylink = undefined
          },
        )
      } catch (error) {
        logger.error("[usePaylink] Error marking transaction as refunded:", error)
        return false
      }
    },
    [],
  )

  /**
   * Create a direct paylink (no identity verification).
   *
   * **Caller-pre-mint contract:** the caller MUST pre-mint `queueId`
   * (from `txLifecycleService.startTrackingTx(PaylinkActionEnum.PAY, ...)`)
   * and `operationId` (from `nextOperationId("paylink-create")`) and pass
   * them in. This eliminates the race window where `handleBack` on the
   * SendFundsLinkNative side could fire before this hook had minted the
   * ids — without ids, the cancel router can't route a CANCELLED writeback
   * to the right row. Re-using ids across calls produces duplicate-row
   * collisions in `recordPreSubmitPaylinkRow`, so each call site MUST
   * mint a fresh pair.
   */
  const createDirectPaylink = useCallback(
    async (
      ids: { queueId: string; operationId: string },
      amount: string,
      expirationDays: number,
      selectedAsset: Asset,
      opts?: {
        /**
         * Cancellation predicate (immediate-cancel-dismiss plan, 2026-05-12).
         * Forwarded to `PaylinkService.createPaylinkContract`, which checks
         * it after consumer-side prep awaits but before `wallet.sendTx`.
         * Mirrors the gate forwarded to `claimPaylink` / `refundPaylink`.
         */
        isCancelled?: () => boolean
        /**
         * Callback fired when the create's pre-dispatch abort gate fires
         * (discriminated via `isPaylinkPreDispatchAbortError`). Consumer
         * (e.g. `SendFundsLinkNative.handleSendTap`) owns the synth-row
         * terminalize via this callback.
         */
        onPreDispatchAbortTerminalized?: () => void
        /**
         * Lazy-start: forwarded into `createPaylinkContract` → `wallet.sendTx`
         * so the UI can block sign/prove/submit until the user confirms. The
         * speculative (lazy) caller passes ONLY this (no `isCancelled`) and
         * owns the single CANCELLED write via `onRowPersisted` + its own
         * idempotent teardown. Undefined for the eager path.
         */
        confirmGate?: Promise<unknown>
        /**
         * Lazy-start: fired synchronously immediately after the pre-submit
         * synth row is persisted, so a speculative caller can anchor its
         * cancel-ownership on the row-persist boundary (the row exists before
         * the run parks on `confirmGate`).
         */
        onRowPersisted?: () => void
        /** Free-text memo the claimer sees; rides the funding `Transfer.meta` and both activity rows. */
        memo?: string
        /** The creator's tag, for the claimer to verify against the funding transfer's sender. */
        senderTag?: string
      },
      /**
       * Explicit claim-window length in seconds.
       */
      expirySecondsOverride?: number,
    ): Promise<PaylinkResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        console.error("[usePaylink] createDirectPaylink: payment service not initialized", {
          paylinkService: !!paylinkService,
          obsidionWallet: !!obsidionWallet,
          obsidionAccount: !!obsidionAccount,
          tokenService: !!tokenService,
          oidcKeyRegistryAddress: paylinkRegistry.oidcKeyRegistryAddress ?? null,
        })
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)
      const { queueId, operationId } = ids
      setCurrentQueueId(queueId)

      // Submit-boundary tracking. `submitted` flips true only once
      // `createPaylinkContract` has returned a txHash (the deploy tx is
      // on-chain). The generic catch reads it to tell a POST-submit failure (a
      // later patch/link-generation step throwing) apart from a true pre-submit
      // failure — declared outside `try` so the catch can see it.
      let submitted = false
      let submittedTxHash: string | undefined

      try {
        const hash = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect, "")

        const nowSeconds = BigInt(Math.floor(Date.now() / 1000))
        const useOverride =
          expirySecondsOverride !== undefined &&
          Number.isFinite(expirySecondsOverride) &&
          expirySecondsOverride > 0
        // No grace: claimable immediately; the refund window makes cancel-before-claim unnecessary.
        const windows = paylinkWindows(
          nowSeconds,
          BigInt(useOverride ? expirySecondsOverride : expirationDays * 86400),
          0n,
        )
        const { atomic: amountBigInt, human: amountHuman } = parseEscrowAmount(
          amount,
          selectedAsset.decimals,
        )

        const initParams: PaylinkInitParams = {
          amount: amountBigInt,
          hash,
          token: AztecAddress.fromStringUnsafe(selectedAsset.address),
          window: windows,
          // Binds the paylink's secrets to the creator, so every escrow is recoverable from the
          // passkey alone. Undefined falls back to random secrets that live only on the local row.
          masterSecret: await getSecretKey(),
          memo: opts?.memo,
          senderTag: opts?.senderTag,
        }

        const usedToken = {
          symbol: selectedAsset.symbol,
          name: selectedAsset.name,
          address: selectedAsset.address,
          logo: selectedAsset.logo,
          amount: amountHuman,
          decimals: selectedAsset.decimals,
          price: selectedAsset.price || 0,
          hasUnknownAmount: false,
        }

        await txLifecycleService.recordPreSubmitPaylinkRow(queueId, operationId, {
          action: PaylinkActionEnum.PAY,
          flavor: "direct",
          token: { ...usedToken },
          obsidionAccountAddress: obsidionAccount.getAddress().toString(),
          tokenAddress: selectedAsset.address,
          memo: opts?.memo,
        })
        // Lazy-start: the synth row now exists — let a speculative caller
        // anchor its cancel-ownership on this boundary (fires before the run
        // parks on `confirmGate` inside `createPaylinkContract`).
        opts?.onRowPersisted?.()

        // Pre-dispatch isCancelled gate (immediate-cancel-dismiss).
        // Closes the front-core-side pre-`createPaylinkContract`
        // race; the SDK has a second gate after its own prep awaits.
        if (opts?.isCancelled?.()) {
          await txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled by user before submit",
          )
          opts.onPreDispatchAbortTerminalized?.()
          return { success: false, error: "AbortError", queueId }
        }

        // Paylink deposit nullifies sender notes via the inner
        // `transfer`; required by `prepareDepositSubmit`.
        const resolveSpendMetadata = await obsidionAccount.makeSpendMetadataResolver()
        const paylinkParams = await paylinkService.createPaylinkContract(
          initParams,
          DEFAULT_CONTRACTS.paylinkDirect,
          {
            operationId,
            ...(opts?.isCancelled !== undefined ? { isCancelled: opts.isCancelled } : {}),
            ...(opts?.confirmGate !== undefined ? { confirmGate: opts.confirmGate } : {}),
            resolveSpendMetadata,
          },
        )

        const txHash = paylinkParams.txHash
        // On-chain submit boundary crossed: anything that throws below has a
        // submitted deploy tx behind it (see the generic catch).
        submitted = true
        submittedTxHash = txHash

        // Patch txHash + secret + partialAddress BEFORE generatePaymentLink.
        // If link generation/storage throws
        // (backend rejects), the row already has the real on-chain hash, so
        // the polling loop's later writeTerminalToTransactionStorage can
        // match by hash and reconcile to SUCCESS once the tx mines. The URL
        // patch is a follow-up after generation succeeds.
        await txLifecycleService.patchTxHashForQueue(queueId, txHash)
        await txLifecycleService.patchPaylinkSynthRow(queueId, {
          payToEmailSecret: paylinkParams.secret.toString(),
          partialAddress: paylinkParams.initHash.toString(),
          taggingSecret: paylinkParams.taggingSecret?.toString(),
          fromClaimable: Number(windows.fromClaimable),
          untilClaimable: Number(windows.untilClaimable),
          refundableUntil: Number(windows.refundableUntil),
        })

        const paymentLink = await paylinkService.generatePaymentLink(paylinkParams)
        await txLifecycleService.patchPaylinkSynthRow(queueId, {
          paylink: paymentLink,
        })
        // Do NOT eagerly mark the row SUCCESS here.
        // `wallet.sendTx({ wait: NO_WAIT })` returns post-submit but
        // pre-mining (`ObsidionWallet.ts:911-912`); writing SUCCESS now
        // would clear `queueId` and flip `canShowCancel = false`, blocking
        // the post-submit on-chain cancel race for the entire mempool
        // window. The terminal SUCCESS write is owned by
        // `TxLifecycleService`'s pending-resolved listener, driven by the
        // polling loop's `node.getTxReceipt` probe of the pending record
        // the wallet wrote. The activity row stays MINING until that lands.

        return {
          success: true,
          txHash,
          paymentLink,
          queueId,
          paylinkParams,
        }
      } catch (error) {
        // Immediate-cancel-dismiss: MARKED pre-dispatch AbortError. The
        // SDK gate inside `paylinkService.createPaylinkContract`
        // fires when the consumer's `isCancelled` predicate returns true.
        // Owner-of-terminalize is the consumer; we write CANCELLED to the
        // synth row and fire the callback so the consumer can clear its
        // attempt-token state.
        if (isPaylinkPreDispatchAbortError(error)) {
          try {
            await txLifecycleService.completeTransaction(
              queueId,
              QueueStatus.CANCELLED,
              undefined,
              "Cancelled by user before submit",
            )
          } catch (terminalizeErr) {
            logger.warn(
              "[usePaylink] completeTransaction CANCELLED failed after pre-dispatch abort:",
              terminalizeErr,
            )
          }
          opts?.onPreDispatchAbortTerminalized?.()
          return { success: false, error: "AbortError", queueId }
        }
        // AbortError early-return. The caller's `handleBack` already
        // wrote CANCELLED to the synth row via the cross-store router and
        // moved the modal into `cleaning-up`; falling through to
        // `completeTransaction(FAILED)` here would clobber the CANCELLED
        // status with FAILED.
        const isAbort =
          error instanceof Error && (error.name === "AbortError" || error.message === "AbortError")
        if (isAbort) {
          return {
            success: false,
            error: "AbortError",
          }
        }
        // `SubmittedPendingRecordPersistError` means `wallet.sendTx`
        // submitted the deploy tx on-chain but `pendingTxStore.create(...)`
        // failed. The paylink contract IS deploying; writing FAILED would
        // mis-classify a successful submit. We patch the row's on-chain
        // hash so the synth row can be matched against an on-chain receipt
        // by hand (Activity tab, future hash-probe reconciliation), but
        // **we do NOT claim auto-reconciliation will land**:
        // `TxLifecycleService.tick` only walks `pendingTxStore.list()`
        // (TxLifecycleService.ts:1272-1296) — and that's exactly the
        // store that failed to write. The synth row will stay MINING
        // until the user navigates to Activity and either sees the
        // mined hash directly or refunds via grace period. Adding a
        // hash-probe registry in TxLifecycleService for this typed path
        // is a separate workstream (out of scope for the cancel-UI
        // refactor; the same gap exists today for send/withdraw on the
        // typed-error path).
        //
        // The caller MUST distinguish this case from a generic create
        // failure via `submittedTrackingFailed: true` — falling through
        // to "amount" with a retry affordance would risk a second escrow
        // for the same paylink.
        if (error instanceof SubmittedPendingRecordPersistError) {
          logger.error(
            "[usePaylink] paylink-deploy submitted but pending-record persist failed:",
            error.message,
          )
          try {
            await txLifecycleService.patchTxHashForQueue(queueId, error.txHash)
          } catch (patchErr) {
            logger.error("[usePaylink] patchTxHashForQueue failed in persist-error path:", patchErr)
          }
          return {
            success: false,
            error: `Submitted; tracking failed: ${error.cause.message}`,
            txHash: error.txHash,
            queueId,
            submittedTrackingFailed: true,
          }
        }
        // Post-submit failure (deploy tx on-chain, a later step threw): generalize
        // the `SubmittedPendingRecordPersistError` path above — leave the row for
        // reconciliation and flag `submittedTrackingFailed`. See
        // `reconcilePostSubmitFailure`.
        if (submitted) {
          return await reconcilePostSubmitFailure(
            txLifecycleService,
            queueId,
            submittedTxHash,
            error,
            "[usePaylink]",
          )
        }
        logger.error("Failed to create direct paylink:", error)
        txLifecycleService.completeTransaction(
          queueId,
          QueueStatus.FAILED,
          undefined,
          error instanceof Error ? error.message : "Unknown error",
        )
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error occurred",
        }
      } finally {
        setIsProcessing(false)
      }
    },
    [
      paylinkService,
      obsidionWallet,
      obsidionAccount,
      tokenService,
      paylinkRegistry,
      txLifecycleService,
    ],
  )

  /**
   * Claim a direct paylink (no proof needed).
   *
   * **Caller-pre-mint contract:** the caller MUST pre-mint
   * `{ queueId, operationId }` and pass them in. The hook owns
   * `kind: "paylink-claim"` internally; the writer fires BEFORE
   * `paylinkService.claimPaylink(...)` so the SDK router's internal
   * `reconstructPaylinkContract` (which hits node RPCs + PXE simulation) has a row
   * to land FAILED on if it rejects.
   *
   * `opts.isCancelled` is checked at two layers: (a) the hook's
   * pre-dispatch gate fires immediately after the writer; (b) the SDK
   * router gates AFTER `reconstructPaylinkContract` and throws the MARKED
   * `makePaylinkPreDispatchAbortError` — the hook's catch routes that
   * via `isPaylinkPreDispatchAbortError` to write CANCELLED + fire
   * `onPreDispatchAbortTerminalized`. Three error classes drive the
   * catch (marked-SDK, unmarked-wallet, persist-error, generic).
   */
  const claimDirectPaylink = useCallback(
    async (
      ids: { queueId: string; operationId: string },
      paylinkParams: PaylinkParams,
      opts: {
        isCancelled: () => boolean
        onPreDispatchAbortTerminalized?: () => void
      },
    ): Promise<PaylinkClaimResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)
      const { queueId, operationId } = ids
      setCurrentQueueId(queueId)

      try {
        // Single-asset: resolve token for the synth row from assets.
        // Falls back to a minimal placeholder if assets aren't loaded yet
        // (the row's token field is presentation-layer; the cancel/terminalize
        // routing only needs the row to exist).
        const note = await readPaylinkNote(
          paylinkService,
          DEFAULT_CONTRACTS.paylinkDirect,
          paylinkParams,
        )
        const walletAsset = selectWalletAsset(assets, activeTokenAddress)
        const decimals =
          walletAsset?.decimals ?? tokenDecimalsForNetwork(currentNetwork?.type ?? Network.SANDBOX)
        const usedToken = {
          symbol: walletAsset?.symbol ?? WALLET_TOKEN_SYMBOL,
          name: walletAsset?.name ?? WALLET_TOKEN_SYMBOL,
          address: walletAsset?.address ?? "",
          logo: walletAsset?.logo ?? "",
          ...claimRowAmount(note, decimals),
          decimals,
          price: walletAsset?.price ?? 0,
        }

        await txLifecycleService.recordPreSubmitPaylinkRow(queueId, operationId, {
          kind: "paylink-claim",
          action: PaylinkActionEnum.CLAIM,
          flavor: "direct",
          token: usedToken,
          obsidionAccountAddress: obsidionAccount.getAddress().toString(),
          tokenAddress: walletAsset?.address,
        })

        // Pre-dispatch isCancelled gate (closes the pre-`reconstructPaylinkContract` race).
        if (opts.isCancelled?.()) {
          await txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled by user before submit",
          )
          opts.onPreDispatchAbortTerminalized?.()
          return { success: false, error: "AbortError", queueId }
        }

        // Claim only RECEIVES notes; no sender-side nullification happens
        // here, so `paylinkService.claimPaylink` does not require (or accept)
        // a `resolveSpendMetadata` resolver. Required-resolver flows
        // (sendToken, exitToL1Private, createPaylinkContract via
        // prepareDepositSubmit) are wired in their own call sites.
        const result = await paylinkService.claimPaylink(
          DEFAULT_CONTRACTS.paylinkDirect,
          paylinkParams,
          {} as ClaimInput,
          {
            operationId,
            kind: "paylink-claim",
            isCancelled: opts.isCancelled,
          },
        )

        const txHash = (await result.txHash).toString()
        patchClaimRowMemo(paylinkService, DEFAULT_CONTRACTS.paylinkDirect, paylinkParams, queueId)
        // Replaces the historical `recordTransaction(...)` post-submit write:
        // `_addTransaction` does not dedup by queueId, so a second insert
        // would create a duplicate row alongside the pre-submit synth row.
        await txLifecycleService.patchTxHashForQueue(queueId, txHash)

        const txResult = await result.txPromise
        // NOTE: do NOT eagerly `completeTransaction(SUCCESS)` here — eager
        // SUCCESS clears `queueId` + flips canShowCancel=false, defeating
        // the mempool cancel window. The polling-loop owns terminal SUCCESS.

        if (paylinkParams.secret) {
          markTransactionAsClaimed(
            paylinkParams.secret.toString(),
            obsidionAccount.getAddress().toString(),
          )
        }

        return {
          success: true,
          txHash: txResult.txHash,
          queueId,
        }
      } catch (error) {
        // Class 1: MARKED SDK pre-dispatch AbortError → hook owns terminalize.
        // The wallet's outer-catch did NOT emit cancelled-local because
        // `withProvingScope` was never entered.
        if (isPaylinkPreDispatchAbortError(error)) {
          await txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled by user before submit",
          )
          opts.onPreDispatchAbortTerminalized?.()
          return { success: false, error: "AbortError", queueId }
        }
        // Class 2: Unmarked wallet-layer AbortError → cancel orchestrator
        // owns terminalize via `cancelPreSubmitByQueueId`. Hook must NOT
        // write a second CANCELLED — duplicate avoidance is by ownership,
        // not by storage guard. We additionally gate on `isCancelled()` so
        // an AbortError-shaped error from a non-cancel source (third-party
        // lib, network adapter throwing generic "AbortError") falls through
        // to the genuine-failure path instead of being silently swallowed.
        const isAbort =
          error instanceof Error && (error.name === "AbortError" || error.message === "AbortError")
        if (isAbort && opts.isCancelled?.()) {
          return { success: false, error: "AbortError", queueId }
        }
        // Class 3: SubmittedPendingRecordPersistError → row stays PENDING;
        // polling loop catches up post-mine. Do NOT mark FAILED. Best-effort
        // patch the on-chain hash onto the synth row so manual recovery
        // (Activity tab "view tx", future hash-probe reconciliation) can
        // match it — mirrors createDirectPaylink's persist-error path.
        if (error instanceof SubmittedPendingRecordPersistError) {
          logger.error(
            "[usePaylink] claim submitted but pending-record persist failed:",
            error.message,
          )
          try {
            await txLifecycleService.patchTxHashForQueue(queueId, error.txHash)
          } catch (patchErr) {
            logger.error(
              "[usePaylink] patchTxHashForQueue failed in claim persist-error path:",
              patchErr,
            )
          }
          return {
            success: false,
            error: `Submitted; tracking failed: ${error.cause.message}`,
            txHash: error.txHash,
            queueId,
          }
        }
        // Class 4: Genuine failure → existing FAILED path.
        logger.error("Failed to claim direct paylink:", error)
        await txLifecycleService.completeTransaction(
          queueId,
          QueueStatus.FAILED,
          undefined,
          error instanceof Error ? error.message : "Unknown error",
        )
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error occurred",
        }
      } finally {
        setIsProcessing(false)
      }
    },
    [
      paylinkService,
      obsidionWallet,
      obsidionAccount,
      txLifecycleService,
      assets,
      markTransactionAsClaimed,
    ],
  )

  /**
   * Refund a paylink (works for any type).
   *
   * **Caller-pre-mint contract:** the caller MUST pre-mint
   * `{ queueId, operationId }`. Hook owns `kind: "paylink-refund"`
   * internally.
   */
  const refundPaylink = useCallback(
    async (
      ids: { queueId: string; operationId: string },
      paylinkParams: PaylinkParams,
      opts: {
        isCancelled: () => boolean
        onPreDispatchAbortTerminalized?: () => void
        /** The creator's own memo, so the refund `Transfer` carries it back. */
        memo?: string
      },
    ): Promise<PaylinkRefundResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)
      const { queueId, operationId } = ids
      setCurrentQueueId(queueId)

      // Double-refund guard.
      const secretStr = paylinkParams.secret.toString()
      const accountStr = obsidionAccount.getAddress().toString()
      if (isRefundInFlight(secretStr)) {
        setIsProcessing(false)
        return { success: false, error: "A refund for this paylink is already in progress." }
      }

      // if no guard is set, set it
      markRefundInFlight(secretStr)
      try {
        const existing = await TransactionStorage.get().getTransactions()
        const payRow = existing.find(matchesEmailPayment(secretStr, accountStr)) as
          | PaylinkTransaction
          | undefined
        if (payRow?.isRefunded) {
          // Clear the guard the early-return holds so a legitimately-refunded
          // row doesn't leave it stuck (matches the `finally` semantics).
          clearRefundInFlight(secretStr)
          setIsProcessing(false)
          return { success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE }
        }
      } catch (lookupErr) {
        logger.warn("[usePaylink] refund pre-flight row lookup failed:", lookupErr)
      }

      try {
        // Must have knowledge of the tagging secret to refund.
        if (!paylinkParams.taggingSecret) {
          return { success: false, error: "Tagging secret not found" }
        }

        const walletAsset = selectWalletAsset(assets, activeTokenAddress)
        const decimals =
          walletAsset?.decimals ?? tokenDecimalsForNetwork(currentNetwork?.type ?? Network.SANDBOX)
        const usedToken = {
          symbol: walletAsset?.symbol ?? WALLET_TOKEN_SYMBOL,
          name: walletAsset?.name ?? WALLET_TOKEN_SYMBOL,
          address: walletAsset?.address ?? "",
          logo: walletAsset?.logo ?? "",
          amount: Number(paylinkParams.amount) / 10 ** decimals,
          decimals,
          price: walletAsset?.price ?? 0,
          hasUnknownAmount: false,
        }

        await txLifecycleService.recordPreSubmitPaylinkRow(queueId, operationId, {
          kind: "paylink-refund",
          action: PaylinkActionEnum.CLAIM_BACK,
          flavor: "direct",
          token: usedToken,
          obsidionAccountAddress: accountStr,
          tokenAddress: walletAsset?.address,
        })

        if (opts.isCancelled?.()) {
          await txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled by user before submit",
          )
          opts.onPreDispatchAbortTerminalized?.()
          return { success: false, error: "AbortError", queueId }
        }

        const paylinkType = paylinkParams.paylinkType as ContractName
        // `refundPaylink` currently does not take a `resolveSpendMetadata`
        // option — the SDK's refund path nullifies the paylink-owned note
        // server-side without calling the spend-metadata helper. If the
        // SDK ever extends this surface, plumb the resolver here the same
        // way `createPaylinkContract` does above.
        const result = await paylinkService.refundPaylink(
          paylinkType,
          paylinkParams.secret,
          paylinkParams.initHash,
          paylinkParams.taggingSecret,
          paylinkParams.txHash ? new TxHash(Fr.fromString(paylinkParams.txHash)) : undefined,
          {
            operationId,
            kind: "paylink-refund",
            isCancelled: opts.isCancelled,
            memo: opts.memo,
          },
        )

        const txHash = (await result.txHash).toString()
        await txLifecycleService.patchTxHashForQueue(queueId, txHash)

        await result.txPromise
        // NOTE: polling-loop owns terminal SUCCESS write — see claimDirectPaylink.

        // mark the transaction as refunded
        await markTransactionAsRefunded(secretStr, accountStr)

        return {
          success: true,
          txHash,
          queueId,
        }
      } catch (error) {
        if (isPaylinkPreDispatchAbortError(error)) {
          await txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled by user before submit",
          )
          opts.onPreDispatchAbortTerminalized?.()
          return { success: false, error: "AbortError", queueId }
        }
        const isAbort =
          error instanceof Error && (error.name === "AbortError" || error.message === "AbortError")
        if (isAbort && opts.isCancelled?.()) {
          return { success: false, error: "AbortError", queueId }
        }
        if (error instanceof SubmittedPendingRecordPersistError) {
          logger.error(
            "[usePaylink] refund submitted but pending-record persist failed:",
            error.message,
          )
          try {
            await txLifecycleService.patchTxHashForQueue(queueId, error.txHash)
          } catch (patchErr) {
            logger.error(
              "[usePaylink] patchTxHashForQueue failed in refund persist-error path:",
              patchErr,
            )
          }
          return {
            success: false,
            error: `Submitted; tracking failed: ${error.cause.message}`,
            txHash: error.txHash,
            queueId,
          }
        }
        // Interim backstop (pre claim-reconciliation PR): a refund of an
        // already-claimed-or-refunded paylink reverts on the shared nullifier.
        // Surface a friendly message instead of a raw revert; the row still
        // terminalizes FAILED below.
        if (isPaylinkAlreadySpentRevert(error)) {
          await txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.FAILED,
            undefined,
            PAYLINK_ALREADY_SPENT_MESSAGE,
          )
          return { success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE, queueId }
        }
        logger.error("Failed to refund paylink:", error)
        await txLifecycleService.completeTransaction(
          queueId,
          QueueStatus.FAILED,
          undefined,
          error instanceof Error ? error.message : "Unknown error",
        )
        return {
          success: false,
          error: error instanceof Error ? error.message : "Unknown error occurred",
        }
      } finally {
        clearRefundInFlight(secretStr)
        setIsProcessing(false)
      }
    },
    [
      paylinkService,
      obsidionWallet,
      obsidionAccount,
      txLifecycleService,
      assets,
      markTransactionAsRefunded,
    ],
  )

  const generatePaymentLink = useCallback(
    async (params: PaylinkParams): Promise<string> => {
      if (!paylinkService) {
        logger.error("Payment service not initialized")
        return ""
      }
      return paylinkService.generatePaymentLink(params)
    },
    [paylinkService],
  )

  return {
    paylinkService,
    isProcessing,
    currentQueueId,
    createDirectPaylink,
    claimDirectPaylink,
    refundPaylink,
    generatePaymentLink,
    markTransactionAsClaimed,
    markTransactionAsRefunded,
  }
}
