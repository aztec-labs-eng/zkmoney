import type { ContractService } from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { Response } from "express"
import type { Job } from "./JobQueue"
import assert from "assert"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

export async function registerContracts(
  contractService: ContractService,
  wallet: ObsidionWalletBackend,
): Promise<void> {
  // there are two contracts that need to be registered on the pxe
  // 1. the bridge contract
  const bridgeArtifact = await contractService.getArtifactForContract("assertedToken")

  const bridgeAddress = process.env.BRIDGE_ADDRESS
  assert(bridgeAddress, "BRIDGE_ADDRESS is not set")
  const bridgeInstance = await wallet.node.getContract(AztecAddress.fromStringUnsafe(bridgeAddress))
  if (bridgeInstance) {
    await wallet.pxe.registerContract({ instance: bridgeInstance, artifact: bridgeArtifact })
  }

  // 2. the token contract
  const tokenArtifact = await contractService.getArtifactForContract("assertedToken")
  const tokenAddress = process.env.TOKEN_ADDRESS
  assert(tokenAddress, "TOKEN_ADDRESS is not set")
  const tokenInstance = await wallet.node.getContract(AztecAddress.fromStringUnsafe(tokenAddress))
  if (tokenInstance) {
    await wallet.pxe.registerContract({ instance: tokenInstance, artifact: tokenArtifact })
  }

  // the bridge contract is the contract that will be used to bridge the tokens
  // the token contract is the contract that will be used to bridge the tokens
}

/**
 * Wrap a promise with a hard timeout that rejects with a labeled error.
 * Mirrors the helper in SweepManager — duplicated to avoid a cross-package
 * import for one tiny utility.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`))
    }, ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  }) as Promise<T>
}

// ── Helpers ─────────────────────────────────────────────────────────────────

export function jobResponse(job: Job) {
  return {
    jobId: job.id,
    status: job.status,
    ...(job.phase !== undefined ? { phase: job.phase } : {}),
    ...(job.result !== undefined ? { result: job.result } : {}),
    ...(job.error !== undefined ? { error: job.error } : {}),
  }
}

/**
 * Send a standardized error response.
 *
 * For 4xx (client errors) the `details` field is included when provided so
 * the caller can understand what was wrong with their input. For 5xx (server
 * errors) only a generic message is sent — never stack traces, SQL errors,
 * or Aztec SDK internals.
 */
export function sendError(res: Response, status: number, message: string, details?: unknown): void {
  if (status >= 500) {
    res.status(status).json({ error: message })
  } else {
    res.status(status).json({
      error: message,
      ...(details !== undefined ? { details } : {}),
    })
  }
}
