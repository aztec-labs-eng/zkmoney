import type { Address } from "viem"
import type { AccountServiceConfig, FeeFloors, GasCaps } from "../../config.js"

/**
 * Slice of AccountServiceConfig the paymaster sub-service depends on. Built only
 * when "paymaster" is enabled, so the required a1 fields are present.
 */
export interface PaymasterConfig {
  chainId: bigint
  registry: Address
  paymaster: Address
  /** The OxideAccountFactory; the only factory a sponsored op's `initCode` may name. */
  factory: Address
  l1RpcUrl: string
  validityWindowSeconds: number
  verificationGasLimit: bigint
  postOpGasLimit: bigint
  gasCaps: GasCaps
  feeFloors: FeeFloors
  signupQuotaPerDevice: number
  reservationLeaseSeconds: number
  maxClaimAttempts: number
}

export function paymasterConfigFrom(config: AccountServiceConfig): PaymasterConfig {
  // The factory is required even though the paymaster never calls it: the allowlist pins it as the
  // only factory a sponsored op's initCode may name.
  if (!config.l1RpcUrl || !config.paymaster || !config.factory) {
    throw new Error(
      "paymaster service requires OXIDE_ACCOUNT_L1_RPC_URL + OXIDE_ACCOUNT_PAYMASTER + OXIDE_ACCOUNT_FACTORY",
    )
  }
  return {
    chainId: config.chainId,
    registry: config.registry,
    paymaster: config.paymaster,
    factory: config.factory,
    l1RpcUrl: config.l1RpcUrl,
    validityWindowSeconds: config.paymasterValidityWindowSeconds,
    verificationGasLimit: config.paymasterVerificationGasLimit,
    postOpGasLimit: config.paymasterPostOpGasLimit,
    gasCaps: config.gasCaps,
    feeFloors: config.feeFloors,
    signupQuotaPerDevice: config.signupQuotaPerDevice,
    reservationLeaseSeconds: config.reservationLeaseSeconds,
    maxClaimAttempts: config.maxClaimAttempts,
  }
}
