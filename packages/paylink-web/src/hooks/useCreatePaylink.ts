import { useState, useCallback, useRef } from "react"
import { usePublicClient, useAccount } from "wagmi"
import { parseUnits } from "viem"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import {
  deriveMnemonicFromSecretKey,
  deriveL1PrivateKey,
  deriveL1Address,
} from "@obsidion/l1-bridge/derivation"
import { computeRecipientHash } from "@obsidion/l1-bridge/hash"
import { createDepositEOASignatures } from "@obsidion/l1-bridge/authorization"
import {
  POLICY_ADDRESS,
  PORTAL_ADDRESS,
  L1_CHAIN_ID,
  L2_BRIDGE_ADDRESS,
  L2_TOKEN_ADDRESS,
  PAYLINK_STORAGE_URL,
  EMAIL_REGISTRY_ADDRESS,
} from "src/config/relayer"
import { postSetup, postSweep, pollSweepJob } from "src/lib/relayerApi"
import { computeCommitmentHash, computePaylinkAddress } from "src/lib/paylinkAddress"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { generatePaylinkUrl } from "src/lib/paylinkUrl"
import type { SendFormState } from "src/types"

// ── Types ─────────────────────────────────────────────────────────────────────

export type PaylinkStep =
  | "idle"
  | "setting-up"
  | "awaiting-transfer"
  | "sweeping"
  | "done"
  | "error"

export interface PaylinkState {
  step: PaylinkStep
  depositEOA?: `0x${string}`
  amountRaw?: bigint
  error?: string
  sweepResult?: {
    sweepTxHash: string
    claimTxHash: string
    amount: string
  }
  paylinkUrl?: string
  formData?: SendFormState
}

export interface UseCreatePaylinkReturn {
  state: PaylinkState
  startCreation: (amount: string, formData: SendFormState, decimals?: number) => Promise<void>
  confirmTransfer: () => Promise<void>
  reset: () => void
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useCreatePaylink(): UseCreatePaylinkReturn {
  const publicClient = usePublicClient()
  const { address: connectedWalletAddress } = useAccount()
  const [state, setState] = useState<PaylinkState>({ step: "idle" })

  // Store intermediate values between steps
  const ctxRef = useRef<{
    secretKey: Fr
    paylinkSecret: Fr
    paylinkAddress: string
    emailRegistryAddress: string
    initHash: Fr
    mnemonic: string
    privateKey: `0x${string}`
    eoaAddress: `0x${string}`
    recipientHash: `0x${string}`
    amountRaw: bigint
    derivationIndex: number
    commitment: string
    fromClaimable: bigint
    untilClaimable: bigint
    formData: SendFormState
    paylinkType: string
  } | null>(null)

  const startCreation = useCallback(
    async (amount: string, formData: SendFormState, decimals = 18) => {
      try {
        setState({ step: "setting-up" })

        const amountRaw = parseUnits(amount, decimals)
        const derivationIndex = 0

        // 1. Generate secret key and derive deposit EOA
        const secretKey = Fr.random()
        const mnemonic = deriveMnemonicFromSecretKey(secretKey)
        const privateKey = deriveL1PrivateKey(mnemonic, derivationIndex)
        const eoaAddress = deriveL1Address(mnemonic, derivationIndex)

        // 2. Generate paylink secret and compute paylink contract address
        const paylinkSecret = Fr.random()
        const now = BigInt(Math.floor(Date.now() / 1000))
        const fromClaimable = now
        const untilClaimable = now + 86400n

        const l2BridgeAddress = AztecAddress.fromString(L2_BRIDGE_ADDRESS)
        const l2TokenAddress = AztecAddress.fromString(L2_TOKEN_ADDRESS)
        const emailRegistryAddress = AztecAddress.fromString(EMAIL_REGISTRY_ADDRESS)

        // Compute commitment hash based on bind type (email vs twitter)
        const commitment = await computeCommitmentHash(
          formData.bindValue as string,
          formData.bindTo,
        )

        // Map bindTo to L1 paylink type
        const paylinkType = formData.bindTo === "x-username" ? "l1TwitterTLS" : "l1SendToEmail"

        console.log("l2BridgeAddress: ", l2BridgeAddress.toString())
        console.log("paylinkSecret: ", paylinkSecret.toString())
        console.log("amountRaw: ", amountRaw.toString())
        console.log("token: ", l2TokenAddress.toString())
        console.log("registryAddress: ", AztecAddress.ZERO.toString())
        console.log("fromClaimable: ", fromClaimable.toString())
        console.log("untilClaimable: ", untilClaimable.toString())

        const sender = connectedWalletAddress as string
        const senderHash = poseidon2Hash([BigInt(sender)])

        const { address: paylinkAddress, initHash } = await computePaylinkAddress(
          paylinkSecret,
          {
            amount: amountRaw,
            commitment,
            token: l2TokenAddress,
            registryAddress: paylinkType === "l1TwitterTLS" ? undefined : emailRegistryAddress,
            fromClaimable,
            untilClaimable,
            senderHash,
          },
          l2BridgeAddress,
          paylinkType,
        )

        console.log("paylinkAddress: ", paylinkAddress.toString())

        // 3. Compute recipientHash using the PAYLINK ADDRESS as recipient
        const recipientHash = computeRecipientHash(
          PORTAL_ADDRESS,
          paylinkAddress.toString() as `0x${string}`,
          BigInt(derivationIndex),
          L1_CHAIN_ID,
        )

        // 4. Get EOA nonce from L1
        if (!publicClient) throw new Error("No public client available")
        const nonce = await publicClient.getTransactionCount({ address: eoaAddress })

        // 5. Create setup signatures (EIP-7702 + init)
        const { authorization, initSignature } = await createDepositEOASignatures({
          privateKey,
          eoaAddress,
          policyAddress: POLICY_ADDRESS,
          recipientHash,
          chainId: L1_CHAIN_ID,
          nonce: BigInt(nonce),
        })

        // 6. POST /setup to relayer
        await postSetup({
          authorization: {
            contractAddress: authorization.contractAddress,
            chainId: authorization.chainId,
            nonce: authorization.nonce,
            r: authorization.r,
            s: authorization.s,
            yParity: authorization.yParity,
            v: authorization.v?.toString(),
          },
          initSignature,
          eoaAddress,
          recipientHash,
          derivationIndex,
        })

        // Store context for transfer + sweep steps
        ctxRef.current = {
          secretKey,
          paylinkSecret,
          paylinkAddress: paylinkAddress.toString(),
          emailRegistryAddress: emailRegistryAddress.toString(),
          initHash,
          mnemonic,
          privateKey,
          eoaAddress,
          recipientHash,
          amountRaw,
          derivationIndex,
          commitment: commitment.toString(),
          fromClaimable,
          untilClaimable,
          formData,
          paylinkType,
        }

        // 7. Ready for user to send tokens
        setState({
          step: "awaiting-transfer",
          depositEOA: eoaAddress,
          amountRaw,
          formData,
        })
      } catch (err) {
        setState({
          step: "error",
          error: err instanceof Error ? err.message : String(err),
        })
      }
    },
    [publicClient],
  )

  const confirmTransfer = useCallback(async () => {
    const ctx = ctxRef.current
    if (!ctx) {
      setState({ step: "error", error: "No creation context" })
      return
    }

    try {
      setState((prev: PaylinkState) => ({ ...prev, step: "sweeping" }))

      // POST /sweep — relayer bridges L1 → L2
      // Pass paylinkSecret + constructor args so the relayer can register the
      // paylink contract on its PXE before the L2 claim.
      // Compute senderHash from connected wallet address for refund verification
      const l1SenderAddress = connectedWalletAddress
      const computedSenderHash = l1SenderAddress
        ? poseidon2Hash([BigInt(l1SenderAddress)]).toString()
        : undefined

      const sweepJob = await postSweep({
        eoaAddress: ctx.eoaAddress,
        recipient: ctx.paylinkAddress,
        derivationIndex: ctx.derivationIndex,
        claimPrivate: true,
        commitment: ctx.commitment,
        fromClaimable: ctx.fromClaimable.toString(),
        untilClaimable: ctx.untilClaimable.toString(),
        registryAddress: ctx.paylinkType === "l1TwitterTLS" ? undefined : ctx.emailRegistryAddress,
        paylinkSecret: ctx.paylinkSecret.toString(),
        paylinkAmount: ctx.amountRaw.toString(),
        paylinkToken: L2_TOKEN_ADDRESS,
        paylinkType: ctx.paylinkType,
        senderHash: computedSenderHash,
        l1SenderAddress,
      })

      // Poll until done
      const result = await pollSweepJob(sweepJob.jobId)

      // Generate the paylink claim URL
      let paylinkUrl: string | undefined
      try {
        paylinkUrl = await generatePaylinkUrl(
          {
            secret: ctx.paylinkSecret,
            initHash: ctx.initHash,
            amount: ctx.amountRaw,
            paylinkType: ctx.paylinkType,
          },
          PAYLINK_STORAGE_URL,
        )
      } catch (err) {
        console.error("Failed to generate paylink URL:", err)
      }

      setState({
        step: "done",
        depositEOA: ctx.eoaAddress,
        amountRaw: ctx.amountRaw,
        sweepResult: result.result,
        paylinkUrl,
        formData: ctx.formData,
      })
    } catch (err) {
      setState((prev: PaylinkState) => ({
        ...prev,
        step: "error",
        error: err instanceof Error ? err.message : String(err),
      }))
    }
  }, [connectedWalletAddress])

  const reset = useCallback(() => {
    ctxRef.current = null
    setState({ step: "idle" })
  }, [])

  return { state, startCreation, confirmTransfer, reset }
}
