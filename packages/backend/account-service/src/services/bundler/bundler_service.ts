/**
 * BundlerService — broadcasts UserOps. Both implementations speak in userOpHashes;
 * `getReceipt` maps one to its L1 tx. Pimlico's bundler when
 * `OXIDE_ACCOUNT_PIMLICO_API_KEY` is set (production), else self-bundling through the
 * EntryPoint from a raw-key dev EOA (anvil/sandbox). Accounts deploy via ERC-4337
 * `initCode` in their first sponsored op.
 */

import type { Hex, PublicClient } from "viem"
import type { PackedUserOperation } from "@oxide/l1-contracts"

import type { AccountServiceConfig } from "../../config.js"
import { PimlicoClient } from "../../pimlico_client.js"
import { PimlicoBundlerService } from "./pimlico_bundler_service.js"
import { withReceiptCache } from "./receiptCache.js"
import { SelfBundlerService } from "./self_bundler_service.js"

/** A UserOp's inclusion receipt. `success` is the op's execution outcome (the EntryPoint swallows op reverts). */
export interface UserOpReceipt {
  txHash: Hex
  success: boolean
}

export interface BundlerService {
  getInfo(): Record<string, unknown>
  /** The EntryPoint's hash of the op — what the credential gate binds and receipts key on. */
  userOpHash(op: PackedUserOperation): Promise<Hex>
  bundle(op: PackedUserOperation): Promise<{ userOpHash: Hex }>
  getReceipt(userOpHash: Hex): Promise<UserOpReceipt | null>
}

export function createBundlerService(
  config: AccountServiceConfig,
  publicClient: PublicClient,
): BundlerService {
  // Receipt lookups are memoized around whichever implementation is selected: the route is open
  // and poll-driven in both modes, so the amplification it exposes is not a Pimlico detail.
  if (config.pimlico) {
    return withReceiptCache(
      new PimlicoBundlerService(new PimlicoClient(config.pimlico), publicClient),
    )
  }
  if (!config.bundlerPrivateKey || !config.l1RpcUrl) {
    throw new Error(
      "bundler service requires OXIDE_ACCOUNT_PIMLICO_API_KEY or OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY (self mode)",
    )
  }
  return withReceiptCache(
    new SelfBundlerService(
      { l1RpcUrl: config.l1RpcUrl, chainId: config.chainId, privateKey: config.bundlerPrivateKey },
      publicClient,
    ),
  )
}
