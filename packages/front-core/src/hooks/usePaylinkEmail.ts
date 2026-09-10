import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useState, useEffect, useCallback } from "react"
import {
  QueueStatus,
  PaylinkActionEnum,
  PaylinkService,
  ContractService,
  PaylinkParams,
  DEFAULT_CONTRACTS,
  SubmittedPendingRecordPersistError,
  isPaylinkPreDispatchAbortError,
} from "@obsidion/sdk"
import type { PaylinkInitParams } from "@obsidion/sdk"
import { ZKJWT_VKEY_HASH, Network, tokenDecimalsForNetwork } from "@obsidion/core/constants"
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
import { reconcilePostSubmitFailure } from "./reconcilePostSubmitFailure"
import { claimRowAmount, patchClaimRowMemo, readPaylinkNote } from "./readPaylinkNote"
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
import { selectWalletAsset } from "../utils/tokenIdentity"
import { logger } from "src/utils/logger"

export interface EmailPaymentResult {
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
   * See `usePaylink.ts`. Callers MUST treat it as a non-retryable submitted
   * state (re-tapping would double-escrow). Distinct from `success: false`
   * with a generic error string (pre-submit).
   */
  submittedTrackingFailed?: boolean
}

export interface EmailClaimResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
}

export interface EmailRefundResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
}

export const usePaylinkEmail = () => {
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const { tokenService, teeSigner, assets, activeTokenAddress } = useAssetContext()
  const { oidcKeyRegistryAddress } = useOidcKeyRegistryContext()
  const [paylinkService, setPaylinkService] = useState<PaylinkService | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [currentQueueId, setCurrentQueueId] = useState<string | null>(null)

  const txLifecycleService = TxLifecycleService.getInstance()

  useEffect(() => {
    const initService = async () => {
      if (!obsidionWallet || !tokenService || !obsidionAccount || !oidcKeyRegistryAddress) return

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
              registryAddress: oidcKeyRegistryAddress,
            })
          : new PaylinkService(
              obsidionWallet,
              obsidionAccount,
              tokenService,
              ContractService.getInstance(),
              oidcKeyRegistryAddress,
            )

        await new Promise((resolve) => setTimeout(resolve, 100))
        setPaylinkService(service)
      } catch (error) {
        logger.error("Error initializing PaylinkService:", error)
      }
    }

    initService()
  }, [obsidionWallet, tokenService, obsidionAccount, oidcKeyRegistryAddress])

  // Fan the TEE signer from `AssetContext` into this hook's own
  // `PaylinkService` instance — the exact mirror of the effect in
  // `usePaylink.ts` (see the comment there for the clear-on-undefined
  // semantics). This hook constructs a SEPARATE PaylinkService, so it
  // needs its own fan-in; without it, paylink creation dies at submit
  // with "[PaylinkService] TEE signer not wired" (found in the 2026-06
  // dev-tier device smoke).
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
        logger.error("[usePaylinkEmail] Error marking transaction as claimed:", error)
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
        logger.error("[usePaylinkEmail] Error marking transaction as refunded:", error)
        return false
      }
    },
    [],
  )

  /**
   * Create an email-protected paylink.
   * Computes email hash, deploys escrow contract, generates encrypted payment link.
   *
   * **Caller-pre-mint contract:** the caller MUST pre-mint `queueId`
   * (from `txLifecycleService.startTrackingTx(PaylinkActionEnum.PAY, ...)`)
   * and `operationId` (from `nextOperationId("paylink-create")`) and pass
   * them in. See `createDirectPaylink` for the rationale — same contract.
   */
  const createEmailPaylink = useCallback(
    async (
      ids: { queueId: string; operationId: string },
      amount: string,
      expirationDays: number,
      email: string,
      selectedAsset: Asset,
      opts?: {
        /**
         * Cancellation predicate (immediate-cancel-dismiss plan, 2026-05-12).
         * Forwarded to `PaylinkService.createPaylinkContract`. Mirrors the
         * direct-paylink wiring in `usePaylink.createDirectPaylink`.
         */
        isCancelled?: () => boolean
        /**
         * Callback fired when the create's pre-dispatch abort gate fires.
         * Consumer owns the synth-row terminalize via this callback.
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
       * Explicit claim-window length in seconds. Mirrors
       * `usePaylink.createDirectPaylink` — positive finite wins over the
       * `expirationDays` day path.
       */
      expirySecondsOverride?: number,
    ): Promise<EmailPaymentResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount || !oidcKeyRegistryAddress) {
        console.error("[usePaylinkEmail] createEmailPaylink: payment service not initialized", {
          paylinkService: !!paylinkService,
          obsidionWallet: !!obsidionWallet,
          obsidionAccount: !!obsidionAccount,
          tokenService: !!tokenService,
          oidcKeyRegistryAddress: oidcKeyRegistryAddress ?? null,
        })
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)
      const { queueId, operationId } = ids
      setCurrentQueueId(queueId)

      // Submit-boundary tracking — see `usePaylink.ts` for the rationale.
      // `submitted` flips true only once `createPaylinkContract` returns a
      // txHash; the generic catch reads it to tell a POST-submit failure apart
      // from a true pre-submit failure. Declared outside `try` for the catch.
      let submitted = false
      let submittedTxHash: string | undefined

      try {
        // Compute email commitment hash
        const emailHash = await paylinkService.computeCommitmentHash(
          DEFAULT_CONTRACTS.paylinkEmail,
          email,
        )

        // Compute timestamps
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
          hash: emailHash,
          token: AztecAddress.fromStringUnsafe(selectedAsset.address),
          // Email paylinks bind the ZKJWT verifying-key hash into the
          // PaylinkNote; the SDK's EmailPaylinkProcessor asserts it is present
          // (PaylinkEmail.deposit takes vkey_hash as a deposit arg).
          vkey_hash: Fr.fromString(ZKJWT_VKEY_HASH),
          window: windows,
          registry_address: oidcKeyRegistryAddress,
          // Binds the paylink's secrets to the creator, so every escrow is recoverable from the
          // passkey alone. Undefined falls back to random secrets that live only on the local row.
          masterSecret: await getSecretKey(),
          memo: opts?.memo,
          email,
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
          flavor: "email",
          token: { ...usedToken },
          to: email,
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

        // Create the paylink contract (deploys escrow, proves tx, sends)
        const resolveSpendMetadata = await obsidionAccount.makeSpendMetadataResolver()
        const paylinkParams = await paylinkService.createPaylinkContract(
          initParams,
          DEFAULT_CONTRACTS.paylinkEmail,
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
        // See usePaylink.ts for rationale —
        // the polling loop's terminal write needs to be able to match the
        // row by tx hash even if link generation throws.
        await txLifecycleService.patchTxHashForQueue(queueId, txHash)
        await txLifecycleService.patchPaylinkSynthRow(queueId, {
          payToEmailSecret: paylinkParams.secret.toString(),
          partialAddress: paylinkParams.initHash.toString(),
          taggingSecret: paylinkParams.taggingSecret?.toString(),
          fromClaimable: Number(windows.fromClaimable),
          untilClaimable: Number(windows.untilClaimable),
          refundableUntil: Number(windows.refundableUntil),
        })

        const paymentLink = await paylinkService.generatePaymentLink({ ...paylinkParams, email })
        await txLifecycleService.patchPaylinkSynthRow(queueId, {
          paylink: paymentLink,
        })
        // Do NOT eagerly mark the row SUCCESS here.
        // See usePaylink.ts for the rationale — `wait: NO_WAIT` returns
        // pre-mining; writing SUCCESS clears the synth-row state and blocks
        // post-submit cancel during the mempool window. The polling loop's
        // pending-resolved listener writes SUCCESS once the tx actually
        // mines.

        return {
          success: true,
          txHash,
          paymentLink,
          queueId,
          paylinkParams,
        }
      } catch (error) {
        // Immediate-cancel-dismiss: MARKED pre-dispatch AbortError.
        // Mirrors `usePaylink.createDirectPaylink` — consumer
        // owns the synth-row terminalize via `onPreDispatchAbortTerminalized`.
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
              "[usePaylinkEmail] completeTransaction CANCELLED failed after pre-dispatch abort:",
              terminalizeErr,
            )
          }
          opts?.onPreDispatchAbortTerminalized?.()
          return { success: false, error: "AbortError", queueId }
        }
        // AbortError early-return. See usePaylink.ts for the rationale.
        const isAbort =
          error instanceof Error && (error.name === "AbortError" || error.message === "AbortError")
        if (isAbort) {
          return {
            success: false,
            error: "AbortError",
          }
        }
        // Parity with `usePaylink.createDirectPaylink`. The deploy tx
        // is on-chain
        // even though `pendingTxStore.create(...)` failed — writing
        // FAILED would mis-classify a successful submit. We patch the
        // row's on-chain hash so it can be matched against an on-chain
        // receipt by hand, but the synth row will stay MINING until the
        // user navigates to Activity (no auto-reconciliation — see
        // usePaylink.ts for the full rationale and the
        // out-of-scope hash-probe-registry follow-up). Caller MUST
        // distinguish via `submittedTrackingFailed: true`.
        if (error instanceof SubmittedPendingRecordPersistError) {
          logger.error(
            "[usePaylinkEmail] paylink-deploy submitted but pending-record persist failed:",
            error.message,
          )
          try {
            await txLifecycleService.patchTxHashForQueue(queueId, error.txHash)
          } catch (patchErr) {
            logger.error(
              "[usePaylinkEmail] patchTxHashForQueue failed in persist-error path:",
              patchErr,
            )
          }
          return {
            success: false,
            error: `Submitted; tracking failed: ${error.cause.message}`,
            txHash: error.txHash,
            queueId,
            submittedTrackingFailed: true,
          }
        }
        // Post-submit failure (deploy tx on-chain, a later step threw): parity
        // with `usePaylink.createDirectPaylink` — leave the row for
        // reconciliation and flag `submittedTrackingFailed`. See
        // `reconcilePostSubmitFailure`.
        if (submitted) {
          return await reconcilePostSubmitFailure(
            txLifecycleService,
            queueId,
            submittedTxHash,
            error,
            "[usePaylinkEmail]",
          )
        }
        logger.error("Failed to create email paylink:", error)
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
      oidcKeyRegistryAddress,
      tokenService,
      txLifecycleService,
    ],
  )

  /**
   * Claim a paylink using a JWT proof (Google or Apple).
   *
   * **Caller-pre-mint contract:** see `claimDirectPaylink` in
   * `usePaylink.ts` — same shape (ids first, params second, opts third).
   * Hook owns `kind: "paylink-claim"`, `flavor: "email"`.
   */
  const claimPayment = useCallback(
    async (
      ids: { queueId: string; operationId: string },
      paylinkParams: PaylinkParams,
      jwt: string,
      provider: "google" | "apple",
      nonce_preimage: bigint,
      opts: {
        isCancelled: () => boolean
        onPreDispatchAbortTerminalized?: () => void
      },
      authorizationCode?: string,
    ): Promise<EmailClaimResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)
      const { queueId, operationId } = ids
      setCurrentQueueId(queueId)

      try {
        const note = await readPaylinkNote(
          paylinkService,
          DEFAULT_CONTRACTS.paylinkEmail,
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
          flavor: "email",
          token: usedToken,
          obsidionAccountAddress: obsidionAccount.getAddress().toString(),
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

        // Build the proof input based on provider
        const proof =
          provider === "apple"
            ? { jwt, provider, authorizationCode: authorizationCode!, nonce_preimage }
            : { jwt, provider, nonce_preimage }

        // Claim only RECEIVES notes; no spend-metadata resolver needed
        // (the SDK's claim path doesn't go through buildTeeOperation
        // with nullified notes).
        const result = await paylinkService.claimPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams,
          proof,
          {
            operationId,
            kind: "paylink-claim",
            isCancelled: opts.isCancelled,
          },
        )

        const txHash = (await result.txHash).toString()
        patchClaimRowMemo(paylinkService, DEFAULT_CONTRACTS.paylinkEmail, paylinkParams, queueId)
        await txLifecycleService.patchTxHashForQueue(queueId, txHash)

        const txResult = await result.txPromise
        // NOTE: polling-loop owns terminal SUCCESS write.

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
            "[usePaylinkEmail] claim submitted but pending-record persist failed:",
            error.message,
          )
          try {
            await txLifecycleService.patchTxHashForQueue(queueId, error.txHash)
          } catch (patchErr) {
            logger.error(
              "[usePaylinkEmail] patchTxHashForQueue failed in claim persist-error path:",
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
        logger.error("Failed to claim payment:", error)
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
   * Claim a paylink using a pre-generated zkJWT proof (cached or fresh).
   *
   * Flavor is `"zk"` (NOT `"email"`) — the row discriminator
   * separates ZK-flavor claims from email-flavor so future presenter
   * copy can render "Claimed via zkPassport" vs "Claimed via Email".
   */
  const claimZkPayment = useCallback(
    async (
      ids: { queueId: string; operationId: string },
      paylinkParams: PaylinkParams,
      zkProof: { vkey: string[]; proof: string[]; public_inputs: string[] },
      opts: {
        isCancelled: () => boolean
        onPreDispatchAbortTerminalized?: () => void
      },
    ): Promise<EmailClaimResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)
      const { queueId, operationId } = ids
      setCurrentQueueId(queueId)

      try {
        const note = await readPaylinkNote(
          paylinkService,
          DEFAULT_CONTRACTS.paylinkEmail,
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
          flavor: "zk",
          token: usedToken,
          obsidionAccountAddress: obsidionAccount.getAddress().toString(),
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

        const result = await paylinkService.claimPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams,
          { zkProof },
          {
            operationId,
            kind: "paylink-claim",
            isCancelled: opts.isCancelled,
          },
        )

        const txHash = (await result.txHash).toString()
        patchClaimRowMemo(paylinkService, DEFAULT_CONTRACTS.paylinkEmail, paylinkParams, queueId)
        await txLifecycleService.patchTxHashForQueue(queueId, txHash)

        const txResult = await result.txPromise
        // NOTE: polling-loop owns terminal SUCCESS write.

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
            "[usePaylinkEmail] zk claim submitted but pending-record persist failed:",
            error.message,
          )
          try {
            await txLifecycleService.patchTxHashForQueue(queueId, error.txHash)
          } catch (patchErr) {
            logger.error(
              "[usePaylinkEmail] patchTxHashForQueue failed in zk claim persist-error path:",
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
        logger.error("Failed to claim payment (ZK):", error)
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
   * Refund a paylink (inside the refund window, or after the claim window expires).
   *
   * Mirrors `refundPaylink` in `usePaylink.ts` — hook owns
   * `kind: "paylink-refund"`, `flavor: "email"`.
   */
  const refundPayment = useCallback(
    async (
      ids: { queueId: string; operationId: string },
      paylinkParams: PaylinkParams,
      opts: {
        isCancelled: () => boolean
        onPreDispatchAbortTerminalized?: () => void
        /** The creator's own memo, so the refund `Transfer` carries it back. */
        memo?: string
      },
    ): Promise<EmailRefundResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)
      const { queueId, operationId } = ids
      setCurrentQueueId(queueId)

      // Double-refund guard. If a refund is already in progress, return an error.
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
        logger.warn("[usePaylinkEmail] refund pre-flight row lookup failed:", lookupErr)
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
          flavor: "email",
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

        const result = await paylinkService.refundPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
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
        // NOTE: polling-loop owns terminal SUCCESS write.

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
            "[usePaylinkEmail] refund submitted but pending-record persist failed:",
            error.message,
          )
          try {
            await txLifecycleService.patchTxHashForQueue(queueId, error.txHash)
          } catch (patchErr) {
            logger.error(
              "[usePaylinkEmail] patchTxHashForQueue failed in refund persist-error path:",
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
        // Interim backstop — see `usePaylink.refundPaylink`.
        if (isPaylinkAlreadySpentRevert(error)) {
          await txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.FAILED,
            undefined,
            PAYLINK_ALREADY_SPENT_MESSAGE,
          )
          return { success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE, queueId }
        }
        logger.error("Failed to refund payment:", error)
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

  /**
   * Generate a payment link from existing paylink params.
   */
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
    createEmailPaylink,
    claimPayment,
    claimZkPayment,
    refundPayment,
    generatePaymentLink,
    markTransactionAsClaimed,
    markTransactionAsRefunded,
  }
}
