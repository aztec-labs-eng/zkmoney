import type { Address } from "viem"
import type { AccountServiceConfig, GasCaps } from "../../config.js"
import type { OpAllowlistConfig } from "../opAllowlist.js"

/**
 * Slice of AccountServiceConfig the bundler sub-service depends on. Built only
 * when "bundler" is enabled, so the required a1 fields are present.
 */
export interface BundlerConfig {
  chainId: bigint
  registry: Address
  factory: Address
  /** The OxidePaymaster a relayed op must be sponsored by (re-checked in the allowlist). */
  paymaster: Address
  l1RpcUrl: string
  gasCaps: GasCaps
  paymasterVerificationGasLimit: bigint
  paymasterPostOpGasLimit: bigint
  deployQuotaPerDevice: number
}

export function bundlerConfigFrom(config: AccountServiceConfig): BundlerConfig {
  // The bundler only ever relays ops sponsored by our paymaster, so it must know
  // that address to re-validate the paymasterAndData slice.
  if (!config.l1RpcUrl || !config.factory || !config.paymaster) {
    throw new Error(
      "bundler service requires OXIDE_ACCOUNT_L1_RPC_URL + OXIDE_ACCOUNT_FACTORY + OXIDE_ACCOUNT_PAYMASTER",
    )
  }
  return {
    chainId: config.chainId,
    registry: config.registry,
    factory: config.factory,
    paymaster: config.paymaster,
    l1RpcUrl: config.l1RpcUrl,
    gasCaps: config.gasCaps,
    paymasterVerificationGasLimit: config.paymasterVerificationGasLimit,
    paymasterPostOpGasLimit: config.paymasterPostOpGasLimit,
    deployQuotaPerDevice: config.deployQuotaPerDevice,
  }
}

/** The allowlist config the bundler re-validates a relayed op against. */
export function bundlerAllowlistConfig(config: BundlerConfig): OpAllowlistConfig {
  return {
    registry: config.registry,
    paymaster: config.paymaster,
    gasCaps: config.gasCaps,
    paymasterVerificationGasLimit: config.paymasterVerificationGasLimit,
    paymasterPostOpGasLimit: config.paymasterPostOpGasLimit,
  }
}
