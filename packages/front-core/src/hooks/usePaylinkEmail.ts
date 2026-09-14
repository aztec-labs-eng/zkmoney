import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useState, useEffect, useCallback } from "react"
import {
  PaylinkActionEnum,
  PaylinkService,
  ContractService,
  PaylinkParams,
  DEFAULT_CONTRACTS,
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
  runTrackedOperation,
} from "src/core"
import { claimRowAmount, patchClaimRowMemo, readPaylinkNote } from "./readPaylinkNote"
import { failedResult } from "./trackedOutcome"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useOidcKeyRegistryContext,
} from "src/contexts"
import { Asset, PaylinkTransaction } from "src/types"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { parseEscrowAmount } from "../utils/escrowAmount"
import { selectWalletAsset } from "../utils/tokenIdentity"
import { logger } from "src/utils/logger"

export interface EmailPaymentResult {
  success: boolean
  error?: string
  txHash?: string
  paymentLink?: string
  queueId?: string
  operationId?: string
  paylinkParams?: PaylinkParams
  /** See `PaylinkResult.submittedTrackingFailed`: a submitted tx whose later step failed. */
  submittedTrackingFailed?: boolean
}

export interface EmailClaimResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
  operationId?: string
  submittedTrackingFailed?: boolean
}

export interface EmailRefundResult {
  success: boolean
  error?: string
  txHash?: string
  queueId?: string
  operationId?: string
  submittedTrackingFailed?: boolean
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
   * Create an email-protected paylink: computes the email commitment, deploys the escrow and
   * generates the encrypted payment link.
   */
  const createEmailPaylink = useCallback(
    async (
      amount: string,
      expirationDays: number,
      email: string,
      selectedAsset: Asset,
      opts?: {
        /** Parks the send after simulation until it resolves; reject to abort before signing. */
        confirmGate?: Promise<unknown>
        /** Free-text memo the claimer sees; rides the funding `Transfer.meta` and both activity rows. */
        memo?: string
        /** The creator's tag, for the claimer to verify against the funding transfer's sender. */
        senderTag?: string
      },
      /** Explicit claim-window length in seconds; positive finite wins over `expirationDays`. */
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
      try {
        const emailHash = await paylinkService.computeCommitmentHash(
          DEFAULT_CONTRACTS.paylinkEmail,
          email,
        )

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
          // Email paylinks bind the ZKJWT verifying-key hash into the PaylinkNote; the SDK's
          // EmailPaylinkProcessor asserts it is present.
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

        const outcome = await runTrackedOperation(
          {
            kind: "paylink-create",
            row: {
              action: PaylinkActionEnum.PAY,
              flavor: "email",
              token: { ...usedToken },
              to: email,
              obsidionAccountAddress: obsidionAccount.getAddress().toString(),
              tokenAddress: selectedAsset.address,
              memo: opts?.memo,
            },
          },
          async ({ queueId, operationId }) => {
            setCurrentQueueId(queueId)
            const resolveSpendMetadata = await obsidionAccount.makeSpendMetadataResolver()
            const paylinkParams = await paylinkService.createPaylinkContract(
              initParams,
              DEFAULT_CONTRACTS.paylinkEmail,
              {
                operationId,
                ...(opts?.confirmGate !== undefined ? { confirmGate: opts.confirmGate } : {}),
                resolveSpendMetadata,
              },
            )
            const txHash = paylinkParams.txHash
            // The secret and windows land before the link is generated, so the row is recoverable
            // even if the link backend rejects.
            await txLifecycleService.patchPaylinkSynthRow(queueId, {
              payToEmailSecret: paylinkParams.secret.toString(),
              fallbackSecret: paylinkParams.fallbackSecret.toString(),
              fromClaimable: Number(windows.fromClaimable),
              untilClaimable: Number(windows.untilClaimable),
              refundableUntil: Number(windows.refundableUntil),
            })
            const paymentLink = await paylinkService.generatePaymentLink(paylinkParams)
            await txLifecycleService.patchPaylinkSynthRow(queueId, { paylink: paymentLink })
            return { txHash, paymentLink, paylinkParams }
          },
        )
        // The row stays MINING until the receipt poller sees the deploy tx mine.
        if (!outcome.success) {
          if (!(outcome.phase === "run" && outcome.aborted)) {
            logger.error("Failed to create email paylink:", outcome.cause)
          }
          return failedResult(outcome)
        }
        return {
          success: true,
          txHash: outcome.value.txHash,
          paymentLink: outcome.value.paymentLink,
          queueId: outcome.queueId,
          operationId: outcome.operationId,
          paylinkParams: outcome.value.paylinkParams,
        }
      } catch (err) {
        logger.error("[usePaylinkEmail] failed before the row was written:", err)
        return { success: false, error: err instanceof Error ? err.message : "Unknown error" }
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
   * Claim a paylink using a pre-generated zkJWT proof (cached or fresh). Flavor is `"zk"`, not
   * `"email"`, so presenters can tell a ZK-flavor claim from an email-flavor one.
   */
  const claimZkPayment = useCallback(
    async (
      paylinkParams: PaylinkParams,
      zkProof: { vkey: string[]; proof: string[]; public_inputs: string[] },
    ): Promise<EmailClaimResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)
      try {
        const note = await readPaylinkNote(paylinkService, paylinkParams)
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

        const outcome = await runTrackedOperation(
          {
            kind: "paylink-claim",
            row: {
              action: PaylinkActionEnum.CLAIM,
              flavor: "zk",
              token: usedToken,
              obsidionAccountAddress: obsidionAccount.getAddress().toString(),
              tokenAddress: walletAsset?.address,
            },
          },
          async ({ queueId, operationId }) => {
            setCurrentQueueId(queueId)
            const result = await paylinkService.claimPaylink(
              DEFAULT_CONTRACTS.paylinkEmail,
              paylinkParams,
              { zkProof },
              { operationId, kind: "paylink-claim" },
            )
            const txHash = (await result.txHash).toString()
            patchClaimRowMemo(paylinkService, paylinkParams, queueId)
            await result.txPromise
            if (paylinkParams.secret) {
              markTransactionAsClaimed(
                paylinkParams.secret.toString(),
                obsidionAccount.getAddress().toString(),
              )
            }
            return { txHash }
          },
        )
        if (!outcome.success) {
          if (!(outcome.phase === "run" && outcome.aborted)) {
            logger.error("Failed to claim payment (ZK):", outcome.cause)
          }
          return failedResult(outcome)
        }
        return {
          success: true,
          txHash: outcome.txHash,
          queueId: outcome.queueId,
          operationId: outcome.operationId,
        }
      } catch (err) {
        logger.error("[usePaylinkEmail] failed before the row was written:", err)
        return { success: false, error: err instanceof Error ? err.message : "Unknown error" }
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

  /** Refund a paylink (inside the refund window, or after the claim window expires). */
  const refundPayment = useCallback(
    async (
      paylinkParams: PaylinkParams,
      opts?: {
        /** The creator's own memo, so the refund `Transfer` carries it back. */
        memo?: string
      },
    ): Promise<EmailRefundResult> => {
      if (!paylinkService || !obsidionWallet || !obsidionAccount) {
        return { success: false, error: "Payment service not initialized" }
      }

      setIsProcessing(true)

      // Double-refund guard. If a refund is already in progress, return an error.
      const secretStr = paylinkParams.secret.toString()
      const accountStr = obsidionAccount.getAddress().toString()
      if (isRefundInFlight(secretStr)) {
        setIsProcessing(false)
        return { success: false, error: "A refund for this paylink is already in progress." }
      }
      // if no guard is set, set it
      markRefundInFlight(secretStr)
      let payRow: PaylinkTransaction | undefined
      try {
        const existing = await TransactionStorage.get().getTransactions()
        payRow = existing.find(matchesEmailPayment(secretStr, accountStr)) as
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
        const walletAsset = selectWalletAsset(assets, activeTokenAddress)
        const decimals =
          walletAsset?.decimals ?? tokenDecimalsForNetwork(currentNetwork?.type ?? Network.SANDBOX)
        const usedToken = {
          symbol: walletAsset?.symbol ?? WALLET_TOKEN_SYMBOL,
          name: walletAsset?.name ?? WALLET_TOKEN_SYMBOL,
          address: walletAsset?.address ?? "",
          logo: walletAsset?.logo ?? "",
          // The link carries no amount; the create row does.
          amount: payRow?.token?.amount ?? 0,
          decimals,
          price: walletAsset?.price ?? 0,
          hasUnknownAmount: payRow?.token?.amount == null,
        }

        const outcome = await runTrackedOperation(
          {
            kind: "paylink-refund",
            row: {
              action: PaylinkActionEnum.CLAIM_BACK,
              flavor: "email",
              token: usedToken,
              obsidionAccountAddress: accountStr,
              tokenAddress: walletAsset?.address,
            },
          },
          async ({ queueId, operationId }) => {
            setCurrentQueueId(queueId)
            try {
              const result = await paylinkService.refundPaylink(paylinkParams, {
                operationId,
                kind: "paylink-refund",
                memo: opts?.memo,
              })
              const txHash = (await result.txHash).toString()
              await result.txPromise
              await markTransactionAsRefunded(secretStr, accountStr)
              return { txHash }
            } catch (err) {
              // A refund of an already-claimed-or-refunded paylink reverts on the shared nullifier,
              // at dispatch or in the receipt.
              if (isPaylinkAlreadySpentRevert(err)) throw new Error(PAYLINK_ALREADY_SPENT_MESSAGE)
              throw err
            }
          },
        )
        if (!outcome.success) {
          if (!(outcome.phase === "run" && outcome.aborted)) {
            logger.error("Failed to refund payment:", outcome.cause)
          }
          return failedResult(outcome)
        }
        return {
          success: true,
          txHash: outcome.value.txHash,
          queueId: outcome.queueId,
          operationId: outcome.operationId,
        }
      } catch (err) {
        logger.error("[usePaylinkEmail] failed before the row was written:", err)
        return { success: false, error: err instanceof Error ? err.message : "Unknown error" }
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
    claimZkPayment,
    refundPayment,
    generatePaymentLink,
    markTransactionAsClaimed,
    markTransactionAsRefunded,
  }
}
