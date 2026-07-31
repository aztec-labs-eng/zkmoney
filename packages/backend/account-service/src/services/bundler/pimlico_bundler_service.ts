import type { Hex, PublicClient } from "viem"
import { type PackedUserOperation, getUserOpHash } from "@oxide/l1-contracts"

import { ENTRYPOINT } from "../../clients.js"
import type { PimlicoClient } from "../../pimlico_client.js"
import type { BundlerService, UserOpReceipt } from "./bundler_service.js"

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
    return { userOpHash: await this.pimlico.sendUserOperation(op) }
  }

  getReceipt(userOpHash: Hex): Promise<UserOpReceipt | null> {
    return this.pimlico.getUserOperationReceipt(userOpHash)
  }
}
