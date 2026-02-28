import { useState, useCallback, useRef } from "react"
import { usePublicClient } from "wagmi"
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
} from "src/config/relayer"
import { postSetup, postSweep, pollSweepJob } from "src/lib/relayerApi"
import { computePaylinkAddress } from "src/lib/paylinkAddress"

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
}

export interface UseCreatePaylinkReturn {
  state: PaylinkState
  startCreation: (amount: string, decimals?: number) => Promise<void>
  confirmTransfer: () => Promise<void>
  reset: () => void
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useCreatePaylink(): UseCreatePaylinkReturn {
  const publicClient = usePublicClient()
  const [state, setState] = useState<PaylinkState>({ step: "idle" })

  // Store intermediate values between steps
  const ctxRef = useRef<{
    secretKey: Fr
    paylinkSecret: Fr
    paylinkAddress: string
    mnemonic: string
    privateKey: `0x${string}`
    eoaAddress: `0x${string}`
    recipientHash: `0x${string}`
    amountRaw: bigint
    derivationIndex: number
    commitment: string
    fromClaimable: bigint
    untilClaimable: bigint
  } | null>(null)

  const startCreation = useCallback(
    async (amount: string, decimals = 18) => {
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

        // For MVP: commitment = Fr.ZERO (unprotected paylink), registry = AztecAddress.ZERO
        const commitment = Fr.ZERO

        console.log("l2BridgeAddress: ", l2BridgeAddress.toString())
        console.log("paylinkSecret: ", paylinkSecret.toString())
        console.log("amountRaw: ", amountRaw.toString())
        console.log("token: ", l2TokenAddress.toString())
        console.log("registryAddress: ", AztecAddress.ZERO.toString())
        console.log("fromClaimable: ", fromClaimable.toString())
        console.log("untilClaimable: ", untilClaimable.toString())

        const paylinkAddress = await computePaylinkAddress(
          paylinkSecret,
          {
            amount: amountRaw,
            commitment,
            token: l2TokenAddress,
            registryAddress: AztecAddress.ZERO,
            fromClaimable,
            untilClaimable,
          },
          l2BridgeAddress,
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
          mnemonic,
          privateKey,
          eoaAddress,
          recipientHash,
          amountRaw,
          derivationIndex,
          commitment: commitment.toString(),
          fromClaimable,
          untilClaimable,
        }

        // 7. Ready for user to send tokens
        setState({
          step: "awaiting-transfer",
          depositEOA: eoaAddress,
          amountRaw,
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
      setState((prev) => ({ ...prev, step: "sweeping" }))

      // POST /sweep — relayer bridges L1 → L2
      // Pass paylinkSecret + constructor args so the relayer can register the
      // paylink contract on its PXE before the L2 claim.
      const sweepJob = await postSweep({
        eoaAddress: ctx.eoaAddress,
        recipient: ctx.paylinkAddress,
        derivationIndex: ctx.derivationIndex,
        claimPrivate: true,
        commitment: ctx.commitment,
        fromClaimable: ctx.fromClaimable.toString(),
        untilClaimable: ctx.untilClaimable.toString(),
        registryAddress: AztecAddress.ZERO.toString(),
        paylinkSecret: ctx.paylinkSecret.toString(),
        paylinkAmount: ctx.amountRaw.toString(),
        paylinkToken: L2_TOKEN_ADDRESS,
      })

      // Poll until done
      const result = await pollSweepJob(sweepJob.jobId)

      setState({
        step: "done",
        depositEOA: ctx.eoaAddress,
        amountRaw: ctx.amountRaw,
        sweepResult: result.result,
      })
    } catch (err) {
      setState((prev) => ({
        ...prev,
        step: "error",
        error: err instanceof Error ? err.message : String(err),
      }))
    }
  }, [])

  const reset = useCallback(() => {
    ctxRef.current = null
    setState({ step: "idle" })
  }, [])

  return { state, startCreation, confirmTransfer, reset }
}
