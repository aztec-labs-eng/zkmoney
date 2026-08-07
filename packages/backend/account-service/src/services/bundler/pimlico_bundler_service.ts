import type { Hex, PublicClient } from "viem"
import { type PackedUserOperation, getUserOpHash } from "@oxide/l1-contracts"

import { ENTRYPOINT } from "../../clients.js"
import { HttpError } from "../../httpError.js"
import type { PimlicoClient } from "../../pimlico_client.js"
import type { BundlerService, UserOpReceipt } from "./bundler_service.js"

// Only unmistakable same-op already-known refusals may classify as a duplicate — a false
// duplicate reports custody the bundler never took. Nonce errors (AA25), replacement-
// underpriced, and policy refusals must fall through to the generic mapping, where the
// client degrades to attempt polling.
const DUPLICATE_PATTERN = /already\s+(known|present|submitted|in\s+(the\s+)?mempool)/i
const NOT_DUPLICATE_PATTERN = /replacement|underpriced|nonce|AA25|policy/i

/** Bundles UserOps through Pimlico's bundler. */
export class PimlicoBundlerService implements BundlerService {
  constructor(
    private readonly pimlico: PimlicoClient,
    private readonly publicClient: PublicClient,
  ) {}

  getInfo(): Record<string, unknown> {
    return { service: "bundler", entryPoint: ENTRYPOINT, mode: "pimlico" }
  }

  userOpHash(op: PackedUserOperation): Promise<Hex> {
    return getUserOpHash(this.publicClient, ENTRYPOINT, op)
  }

  async bundle(op: PackedUserOperation): Promise<{ userOpHash: Hex }> {
    try {
      return { userOpHash: await this.pimlico.sendUserOperation(op) }
    } catch (err) {
      if (
        err instanceof Error &&
        DUPLICATE_PATTERN.test(err.message) &&
        !NOT_DUPLICATE_PATTERN.test(err.message)
      ) {
        console.log(`[bundler/bundle] duplicate: op for ${op.sender} already in Pimlico's mempool`)
        throw new HttpError(409, "op already submitted", { details: { reason: "duplicate" } })
      }
      throw err
    }
  }

  getReceipt(userOpHash: Hex): Promise<UserOpReceipt | null> {
    return this.pimlico.getUserOperationReceipt(userOpHash)
  }
}
