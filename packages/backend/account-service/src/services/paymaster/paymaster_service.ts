/**
 * PaymasterService — sponsors UserOps. Read-only on chain; never submits. Two
 * implementations behind a boot-time switch: Pimlico's verifying paymaster when
 * `OXIDE_ACCOUNT_PIMLICO_API_KEY` is set (production), else our own OxidePaymaster
 * signed with a raw dev key (anvil/sandbox).
 */

import type { PublicClient } from "viem"
import type { PackedUserOperation } from "@oxide/l1-contracts"

import type { AccountServiceConfig } from "../../config.js"
import { PimlicoClient, type SponsoredFields } from "../../pimlico_client.js"
import { PimlicoPaymasterService } from "./pimlico_paymaster_service.js"
import { SelfPaymasterService } from "./self_paymaster_service.js"

/**
 * The result of sponsoring an op: exactly the fields the sponsorship fixed (the account
 * signs over all of them), never the caller's own fields. `validUntil`/`validAfter` are 0
 * when unbounded or managed by the sponsor internally (Pimlico embeds validity in
 * paymasterData).
 */
export type Sponsorship = SponsoredFields & { validUntil: bigint; validAfter: bigint }

export interface PaymasterService {
  getInfo(): Record<string, unknown>
  sponsor(op: PackedUserOperation): Promise<Sponsorship>
}

export function createPaymasterService(
  config: AccountServiceConfig,
  publicClient: PublicClient,
): PaymasterService {
  if (config.pimlico) {
    return new PimlicoPaymasterService(new PimlicoClient(config.pimlico))
  }
  if (!config.paymaster) {
    throw new Error(
      "paymaster service requires OXIDE_ACCOUNT_PIMLICO_API_KEY or OXIDE_ACCOUNT_PAYMASTER (self mode)",
    )
  }
  if (!config.paymasterSignerPrivateKey) {
    throw new Error("self-mode paymaster requires OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY")
  }
  return new SelfPaymasterService(
    {
      paymaster: config.paymaster,
      signerPrivateKey: config.paymasterSignerPrivateKey,
      validityWindowSeconds: config.paymasterValidityWindowSeconds,
      verificationGasLimit: config.paymasterVerificationGasLimit,
      postOpGasLimit: config.paymasterPostOpGasLimit,
    },
    publicClient,
  )
}
