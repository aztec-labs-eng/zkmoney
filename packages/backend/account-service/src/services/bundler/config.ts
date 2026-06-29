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
  l1RpcUrl: string
  gasCaps: GasCaps
  paymasterVerificationGasLimit: bigint
  paymasterPostOpGasLimit: bigint
}

export function bundlerConfigFrom(config: AccountServiceConfig): BundlerConfig {
  if (!config.l1RpcUrl || !config.factory) {
    throw new Error("bundler service requires OXIDE_ACCOUNT_L1_RPC_URL + OXIDE_ACCOUNT_FACTORY")
  }
  return {
    chainId: config.chainId,
    registry: config.registry,
    factory: config.factory,
    l1RpcUrl: config.l1RpcUrl,
    gasCaps: config.gasCaps,
    paymasterVerificationGasLimit: config.paymasterVerificationGasLimit,
    paymasterPostOpGasLimit: config.paymasterPostOpGasLimit,
  }
}

/** The allowlist config the bundler re-validates a relayed op against. */
export function bundlerAllowlistConfig(config: BundlerConfig): OpAllowlistConfig {
  return {
    registry: config.registry,
    gasCaps: config.gasCaps,
    paymasterVerificationGasLimit: config.paymasterVerificationGasLimit,
    paymasterPostOpGasLimit: config.paymasterPostOpGasLimit,
  }
}
