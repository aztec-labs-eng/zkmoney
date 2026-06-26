import { useState, useEffect, useCallback } from "react"
import {
  QueueStatus,
  PaylinkActionEnum,
  PaylinkService,
  ContractService,
  PaylinkParams,
  DEFAULT_CONTRACTS,
  Network,
  SubmittedPendingRecordPersistError,
  isPaylinkPreDispatchAbortError,
} from "@obsidion/sdk"
import type { PaylinkInitParams } from "@obsidion/sdk"
import { TxLifecycleService, TransactionStorage, NetworkStorage } from "src/core"
import { globalEventEmitter } from "src/core/services"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  usePaylinkRegistryContext,
} from "src/contexts"
import { Asset, PaylinkTransaction } from "src/types"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"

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
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService, teeSigner, assets } = useAssetContext()
  const { registryUrl, emailRegistryAddress, paylinkStorageUrl } = usePaylinkRegistryContext()
  const [paylinkService, setPaylinkService] = useState<PaylinkService | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [currentQueueId, setCurrentQueueId] = useState<string | null>(null)

  const txLifecycleService = TxLifecycleService.getInstance()

  useEffect(() => {
    const initService = async () => {
      if (!obsidionWallet || !tokenService || !obsidionAccount || !emailRegistryAddress) return

      try {
        const service = new PaylinkService(
          obsidionWallet,
          obsidionAccount,
          tokenService,
          ContractService.getInstance(),
          emailRegistryAddress,
          paylinkStorageUrl,
        )

        await new Promise((resolve) => setTimeout(resolve, 100))
        setPaylinkService(service)
      } catch (error) {
        console.error("Error initializing PaylinkService:", error)
      }
    }

    initService()
  }, [obsidionWallet, tokenService, obsidionAccount, emailRegistryAddress])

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

  const matchesEmailPayment = (
    payToEmailSecret: string,
    obsidionAccountAddress: string,
  ) => (tx: any) =>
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
        console.error("[usePaylinkEmail] Error marking transaction as claimed:", error)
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
        console.error("[usePaylinkEmail] Error marking transaction as refunded:", error)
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
      },
    ): Promise<EmailPaymentResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount || !emailRegistryAddress) {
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
        const fromClaimable = nowSeconds
        const untilClaimable = nowSeconds + BigInt(expirationDays * 86400)

        // Parse amount to bigint with decimals
        const amountBigInt = BigInt(Math.round(parseFloat(amount) * 10 ** selectedAsset.decimals))

        const initParams: PaylinkInitParams = {
          amount: amountBigInt,
          hash: emailHash,
          token: AztecAddress.fromString(selectedAsset.address),
          from_claimable: fromClaimable,
          until_claimable: untilClaimable,
          registry_address: emailRegistryAddress,
        }

        const usedToken = {
          symbol: selectedAsset.symbol,
          name: selectedAsset.name,
          address: selectedAsset.address,
          logo: selectedAsset.logo,
          amount: parseFloat(amount),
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
        })

        // Generate encrypted payment link
        const paymentLink = await paylinkService.generatePaymentLink(paylinkParams)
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
            console.warn(
              "[usePaylinkEmail] completeTransaction CANCELLED failed after pre-dispatch abort:",
              terminalizeErr,
            )
          }
          opts?.onPreDispatchAbortTerminalized?.()
          return { success: false, error: "AbortError", queueId }
        }
        // AbortError early-return. See usePaylink.ts for the rationale.
        const isAbort =
          error instanceof Error &&
          (error.name === "AbortError" || error.message === "AbortError")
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
          console.error(
            "[usePaylinkEmail] paylink-deploy submitted but pending-record persist failed:",
            error.message,
          )
          try {
            await txLifecycleService.patchTxHashForQueue(queueId, error.txHash)
          } catch (patchErr) {
            console.error(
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
        // Post-submit failure: parity with `usePaylink.createDirectPaylink`.
        // `createPaylinkContract` already returned a txHash (the deploy tx is
        // on-chain) but a later patch/link-generation step threw. Writing
        // FAILED would mis-classify a submitted tx, so leave the row in its
        // pre-mining state for the polling loop to reconcile via the
        // already-patched on-chain hash, best-effort re-patch the hash, and
        // flag `submittedTrackingFailed` so the caller treats it as a
        // non-retryable submitted state instead of a generic failure.
        if (submitted) {
          console.error(
            "[usePaylinkEmail] paylink-deploy submitted but a post-submit step failed:",
            error instanceof Error ? error.message : error,
          )
          try {
            // submittedTxHash is set in lockstep with `submitted` above.
            await txLifecycleService.patchTxHashForQueue(queueId, submittedTxHash!)
          } catch (patchErr) {
            console.error(
              "[usePaylinkEmail] patchTxHashForQueue failed in post-submit failure path:",
              patchErr,
            )
          }
          return {
            success: false,
            error: error instanceof Error ? error.message : "Unknown error occurred",
            txHash: submittedTxHash,
            queueId,
            submittedTrackingFailed: true,
          }
        }
        console.error("Failed to create email paylink:", error)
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
      emailRegistryAddress,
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
        const usdcAsset = assets?.find((a) => a.symbol === "USDC")
        const decimals = usdcAsset?.decimals ?? 6
        const usedToken = {
          symbol: usdcAsset?.symbol ?? "USDC",
          name: usdcAsset?.name ?? "USDC",
          address: usdcAsset?.address ?? "",
          logo: usdcAsset?.logo ?? "",
          amount: Number(paylinkParams.amount) / 10 ** decimals,
          decimals,
          price: usdcAsset?.price ?? 0,
          hasUnknownAmount: false,
        }

        await txLifecycleService.recordPreSubmitPaylinkRow(queueId, operationId, {
          kind: "paylink-claim",
          action: PaylinkActionEnum.CLAIM,
          flavor: "email",
          token: usedToken,
          obsidionAccountAddress: obsidionAccount.getAddress().toString(),
          tokenAddress: usdcAsset?.address,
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
          error instanceof Error &&
          (error.name === "AbortError" || error.message === "AbortError")
        if (isAbort && opts.isCancelled?.()) {
          return { success: false, error: "AbortError", queueId }
        }
        if (error instanceof SubmittedPendingRecordPersistError) {
          console.error(
            "[usePaylinkEmail] claim submitted but pending-record persist failed:",
            error.message,
          )
          try {
            await txLifecycleService.patchTxHashForQueue(queueId, error.txHash)
          } catch (patchErr) {
            console.error(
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
        console.error("Failed to claim payment:", error)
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
        const usdcAsset = assets?.find((a) => a.symbol === "USDC")
        const decimals = usdcAsset?.decimals ?? 6
        const usedToken = {
          symbol: usdcAsset?.symbol ?? "USDC",
          name: usdcAsset?.name ?? "USDC",
          address: usdcAsset?.address ?? "",
          logo: usdcAsset?.logo ?? "",
          amount: Number(paylinkParams.amount) / 10 ** decimals,
          decimals,
          price: usdcAsset?.price ?? 0,
          hasUnknownAmount: false,
        }

        await txLifecycleService.recordPreSubmitPaylinkRow(queueId, operationId, {
          kind: "paylink-claim",
          action: PaylinkActionEnum.CLAIM,
          flavor: "zk",
          token: usedToken,
          obsidionAccountAddress: obsidionAccount.getAddress().toString(),
          tokenAddress: usdcAsset?.address,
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
          error instanceof Error &&
          (error.name === "AbortError" || error.message === "AbortError")
        if (isAbort && opts.isCancelled?.()) {
          return { success: false, error: "AbortError", queueId }
        }
        if (error instanceof SubmittedPendingRecordPersistError) {
          console.error(
            "[usePaylinkEmail] zk claim submitted but pending-record persist failed:",
            error.message,
          )
          try {
            await txLifecycleService.patchTxHashForQueue(queueId, error.txHash)
          } catch (patchErr) {
            console.error(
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
        console.error("Failed to claim payment (ZK):", error)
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
   * Refund a paylink (either pre-claim grace period or post-claim window expiry).
   *
   * Mirrors `refundPaylink` in `usePaylink.ts` — hook owns
   * `kind: "paylink-refund"`, `flavor: "email"`.
   */
  const refundPayment = useCallback(
    async (
      ids: { queueId: string; operationId: string },
      paylinkParams: PaylinkParams,
      gracePeriod: boolean,
      opts: {
        isCancelled: () => boolean
        onPreDispatchAbortTerminalized?: () => void
      },
    ): Promise<EmailRefundResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)
      const { queueId, operationId } = ids
      setCurrentQueueId(queueId)

      try {
        const usdcAsset = assets?.find((a) => a.symbol === "USDC")
        const decimals = usdcAsset?.decimals ?? 6
        const usedToken = {
          symbol: usdcAsset?.symbol ?? "USDC",
          name: usdcAsset?.name ?? "USDC",
          address: usdcAsset?.address ?? "",
          logo: usdcAsset?.logo ?? "",
          amount: Number(paylinkParams.amount) / 10 ** decimals,
          decimals,
          price: usdcAsset?.price ?? 0,
          hasUnknownAmount: false,
        }

        await txLifecycleService.recordPreSubmitPaylinkRow(queueId, operationId, {
          kind: "paylink-refund",
          action: PaylinkActionEnum.CLAIM_BACK,
          flavor: "email",
          token: usedToken,
          obsidionAccountAddress: obsidionAccount.getAddress().toString(),
          tokenAddress: usdcAsset?.address,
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
          paylinkParams.ciphertext,
          new TxHash(Fr.fromString(paylinkParams.txHash)),
          gracePeriod,
          {
            operationId,
            kind: "paylink-refund",
            isCancelled: opts.isCancelled,
          },
        )

        const txHash = (await result.txHash).toString()
        await txLifecycleService.patchTxHashForQueue(queueId, txHash)

        await result.txPromise
        // NOTE: polling-loop owns terminal SUCCESS write.

        markTransactionAsRefunded(
          paylinkParams.secret.toString(),
          obsidionAccount.getAddress().toString(),
        )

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
          error instanceof Error &&
          (error.name === "AbortError" || error.message === "AbortError")
        if (isAbort && opts.isCancelled?.()) {
          return { success: false, error: "AbortError", queueId }
        }
        if (error instanceof SubmittedPendingRecordPersistError) {
          console.error(
            "[usePaylinkEmail] refund submitted but pending-record persist failed:",
            error.message,
          )
          try {
            await txLifecycleService.patchTxHashForQueue(queueId, error.txHash)
          } catch (patchErr) {
            console.error(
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
        console.error("Failed to refund payment:", error)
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
      markTransactionAsRefunded,
    ],
  )

  /**
   * Generate a payment link from existing paylink params.
   */
  const generatePaymentLink = useCallback(
    async (params: PaylinkParams): Promise<string> => {
      if (!paylinkService) {
        console.error("Payment service not initialized")
        return ""
      }
      return paylinkService.generatePaymentLink(params)
    },
    [paylinkService],
  )

  /**
   * Send a paylink notification email to the recipient.
   */
  const sendPaylinkEmail = useCallback(
    async (email: string, paylink: string, txHash: string, networkId: string): Promise<boolean> => {
      const network = (await NetworkStorage.get().getNetwork()).type
      if (network === Network.SANDBOX) {
        console.log("Skipping paylink email in sandbox")
        return false
      }

      // TODO: mailgun is not supported for alpha
      // try {
      //   const response = await fetch(`${registryUrl}/api/mailgun/send-paylink`, {
      //     method: "POST",
      //     headers: {
      //       "Content-Type": "application/json",
      //     },
      //     body: JSON.stringify({ email, paylink, txHash, networkId }),
      //   })

      //   if (!response.ok) {
      //     const errorText = await response.text()
      //     console.error("Error response:", errorText)
      //     throw new Error(`Failed to send email: ${response.status} - ${errorText}`)
      //   }
      return true
      // } catch (error) {
      //   console.error("Failed to send paylink email:", error)
      //   return false
      // }
    },
    [registryUrl],
  )

  /**
   * gate the recipient notification on the row reaching SUCCESS.
   * Without this, the email fires post-submit but pre-mine
   * — a later cancel-race win would leave the recipient with a stale link
   * for a paylink the on-chain contract has rejected.
   *
   * Subscribes to `globalEventEmitter.transactionsUpdated`. On each event,
   * looks up the row by `txHash` (stable across the row's lifetime; queueId
   * gets cleared on terminal). On SUCCESS → fire `sendPaylinkEmail` + unsub.
   * On FAILED/CANCELLED/REPLACED → unsub without firing. Idempotent under
   * duplicate emits via the local `fired` flag.
   *
   * Bounded TTL (`SCHEDULE_EMAIL_TTL_MS`). A row
   * stuck in MINING (lost storage write, disabled lifecycle loop) used to
   * leak the global listener for the rest of the app session. After TTL the
   * scheduler drops the listener regardless of status — the email is lost,
   * but the listener doesn't accumulate. Callers can also detach early via
   * the returned unsub handle (e.g. on component unmount).
   */
  const scheduleEmailNotificationOnSuccess = useCallback(
    (
      queueId: string,
      email: string,
      paylink: string,
      txHash: string,
      networkId: string = "",
    ): (() => void) => {
      let fired = false
      let unsub: (() => void) | undefined
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined

      const stop = () => {
        if (unsub) {
          unsub()
          unsub = undefined
        }
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle)
          timeoutHandle = undefined
        }
      }

      const check = async () => {
        if (fired) return
        try {
          const txs = await TransactionStorage.get().getTransactions()
          // Re-check `fired` after the await: the initial check + a
          // transactionsUpdated emit can both reach this point with the
          // closure flag still false. JS is single-threaded so the
          // synchronous `if (fired) return; fired = true` block below is
          // atomic — only one path lands the side effect.
          if (fired) return
          const row = txs.find((t) => (t.txHash ?? "") === txHash)
          if (!row) return // row may not be loaded yet on cold-launch
          const detailed = (row as { detailedStatus?: QueueStatus }).detailedStatus
          if (detailed === QueueStatus.SUCCESS) {
            fired = true
            stop()
            sendPaylinkEmail(email, paylink, txHash, networkId).catch((err) => {
              console.error("[usePaylinkEmail] gated sendPaylinkEmail failed:", err)
            })
          } else if (
            detailed === QueueStatus.FAILED ||
            detailed === QueueStatus.CANCELLED ||
            detailed === QueueStatus.REPLACED
          ) {
            // Terminal-not-success: never notify the recipient.
            fired = true
            stop()
          }
        } catch (err) {
          console.error("[usePaylinkEmail] scheduleEmailNotificationOnSuccess check failed:", err)
        }
      }

      const listener = () => {
        void check()
      }
      globalEventEmitter.onTransactionsUpdated(listener)
      unsub = () => globalEventEmitter.offTransactionsUpdated(listener)

      // 10-minute TTL — generous compared to typical paylink-create mine
      // time (~30-60s) but bounded so a stuck-MINING row doesn't leak the
      // listener forever.
      timeoutHandle = setTimeout(() => {
        if (!fired) {
          fired = true
          console.warn(
            `[usePaylinkEmail] scheduleEmailNotificationOnSuccess TTL expired for txHash ${txHash} — dropping listener`,
          )
          stop()
        }
      }, 10 * 60 * 1000)

      // Defensive: row may already be SUCCESS by the time we attach (very
      // unlikely with mining latency but cheap to check).
      void check()

      // Return an unsub handle so callers can detach proactively (e.g.
      // component unmount, user navigates away). Calling the returned
      // handle sets `fired = true` and stops the listener — re-fire is a
      // no-op.
      return () => {
        fired = true
        stop()
      }
    },
    [sendPaylinkEmail],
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
    sendPaylinkEmail,
    scheduleEmailNotificationOnSuccess,
  }
}
