import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { Response } from "express"
import type { BridgeService } from "./BridgeService.js"
import { relayerState } from "./RelayerState.js"
import type { ContractName } from "@obsidion/sdk"

// ── Types ─────────────────────────────────────────────────────────────────────

export interface PaylinkConstructorArgsParams {
  paylinkAmount: string
  commitment: string
  paylinkToken: string
  registryAddress?: string
  fromClaimable: string
  untilClaimable: string
  senderHash?: string
  paylinkType?: string
}

export interface RegisterPaylinkParams {
  paylinkSecret?: string
  paylinkAmount?: string
  paylinkToken?: string
  commitment?: string
  fromClaimable?: string
  untilClaimable?: string
  registryAddress?: string
  senderHash?: string
  paylinkType?: ContractName
}

export interface StorePaylinkParams {
  paylinkSecret?: string
  l1SenderAddress?: string
  paylinkType: ContractName
  paylinkAmount?: string
  commitment?: string
  paylinkToken?: string
  registryAddress?: string
  fromClaimable?: string
  untilClaimable?: string
  senderHash?: string
  recipient: string
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Build constructor args array for a paylink contract based on paylinkType.
 * Returns `{ args, error? }` — if error is set, the caller should return it.
 */
export function buildPaylinkConstructorArgs(params: PaylinkConstructorArgsParams): {
  args: unknown[]
  error?: string
} {
  const resolvedType = params.paylinkType || "l1SendToEmail"

  if (resolvedType === "l1TwitterTLS") {
    return {
      args: [
        BigInt(params.paylinkAmount),
        Fr.fromString(params.commitment),
        AztecAddress.fromString(params.paylinkToken),
        BigInt(params.fromClaimable),
        BigInt(params.untilClaimable),
        params.senderHash ? new Fr(BigInt(params.senderHash)) : Fr.ZERO,
      ],
    }
  }

  // Email (default): requires registryAddress
  if (!params.registryAddress) {
    return { args: [], error: "registryAddress is required for email paylinks" }
  }
  return {
    args: [
      BigInt(params.paylinkAmount),
      Fr.fromString(params.commitment),
      AztecAddress.fromString(params.paylinkToken),
      AztecAddress.fromString(params.registryAddress),
      BigInt(params.fromClaimable),
      BigInt(params.untilClaimable),
      params.senderHash ? new Fr(BigInt(params.senderHash)) : Fr.ZERO,
    ],
  }
}

/**
 * Register a paylink contract on the PXE if all required params are present.
 * Returns false if an error response was sent (caller should return early).
 */
export async function registerPaylinkIfNeeded(
  params: RegisterPaylinkParams,
  bridgeService: BridgeService,
  res: Response,
): Promise<boolean> {
  if (
    !params.paylinkSecret ||
    !params.paylinkAmount ||
    !params.paylinkToken ||
    !params.commitment ||
    !params.fromClaimable ||
    !params.untilClaimable
  ) {
    return true // nothing to register — OK
  }

  try {
    const resolvedType = params.paylinkType || "l1SendToEmail"
    const { args, error } = buildPaylinkConstructorArgs({
      paylinkAmount: params.paylinkAmount,
      commitment: params.commitment,
      paylinkToken: params.paylinkToken,
      registryAddress: params.registryAddress,
      fromClaimable: params.fromClaimable,
      untilClaimable: params.untilClaimable,
      senderHash: params.senderHash,
      paylinkType: resolvedType,
    })

    if (error) {
      res.status(400).json({ error })
      return false
    }

    await bridgeService.registerPaylinkContractBridge(
      Fr.fromString(params.paylinkSecret),
      args,
      resolvedType,
    )
    return true
  } catch (err) {
    console.error("[POST /sweep] paylink registration failed:", err)
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    return false
  }
}

/**
 * Store a paylink record in relayerState for refund tracking.
 */
export async function storePaylinkRecord(
  params: StorePaylinkParams,
  jobId: string,
  claimBlockNumber: number,
  bridgeService: BridgeService,
  config: { l1ChainId: string; portalAddress: string },
) {
  if (!params.paylinkSecret || !params.l1SenderAddress) return

  relayerState.addPaylink({
    id: jobId,
    paylinkAddress: params.recipient,
    paylinkSecret: params.paylinkSecret,
    paylinkType: params.paylinkType,
    constructorArgs: JSON.stringify({
      paylinkAmount: params.paylinkAmount,
      commitment: params.commitment,
      paylinkToken: params.paylinkToken,
      registryAddress: params.registryAddress,
      fromClaimable: params.fromClaimable,
      untilClaimable: params.untilClaimable,
      senderHash: params.senderHash,
    }),
    untilClaimable: Number(params.untilClaimable),
    fromClaimable: Number(params.fromClaimable),
    amount: String(params.paylinkAmount),
    l1SenderAddress: params.l1SenderAddress,
    senderHash: params.senderHash || "",
    tokenAddress: params.paylinkToken || "",
    bridgeAddress: (await bridgeService.getBridgeAddress()).toString(),
    l1ChainId: config.l1ChainId,
    portalAddress: config.portalAddress,
    claimBlockNumber,
    status: "active",
    createdAt: Date.now(),
  })
}
