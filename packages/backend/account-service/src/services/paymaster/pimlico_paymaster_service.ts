import type { PackedUserOperation } from "@oxide/l1-contracts"

import { ENTRYPOINT } from "../../clients.js"
import type { PimlicoClient } from "../../pimlico_client.js"
import type { PaymasterService, Sponsorship } from "./paymaster_service.js"

/** Sponsors ops through Pimlico's verifying paymaster, which also re-prices the op's gas. */
export class PimlicoPaymasterService implements PaymasterService {
  constructor(private readonly pimlico: PimlicoClient) {}

  getInfo(): Record<string, unknown> {
    return { service: "paymaster", entryPoint: ENTRYPOINT, mode: "pimlico" }
  }

  /** Validity is embedded in Pimlico's paymasterData; it is not surfaced, so 0/0 here. */
  async sponsor(op: PackedUserOperation): Promise<Sponsorship> {
    return { ...(await this.pimlico.sponsorUserOperation(op)), validUntil: 0n, validAfter: 0n }
  }
}
