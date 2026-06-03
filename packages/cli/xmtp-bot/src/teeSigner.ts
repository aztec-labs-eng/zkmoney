/**
 * TEE signer construction for the bot's self-funding (oxide deposit → claim).
 *
 * Mirrors the relayer's `resolveTeeSigner` (createRelayerBackend.ts) but scoped
 * to the bot: builds an {@link ITEESigner} bound to the deployed bridge's
 * context so the L2 `claim` the bot submits is accepted by the AssertedToken's
 * `approved_signers` (the same signer the relayer registered on the portal).
 *
 *   - sandbox  → `TEE_BACKEND=local`: `LocalTEESignerClient.fromEnv` reads
 *                `TEE_SECP_SK` (same key the relayer/portal use).
 *   - testnet+ → `TEE_BACKEND=remote`: `RemoteTEESignerClient.connect` against
 *                the enclave at `TEE_ENCLAVE_HTTP_URL`. The remote signer's
 *                bridge context is baked at connect, so the L2 bridge address
 *                must already be resolved before calling this.
 *
 * Reuses the relayer's lightweight `tee/` clients via a relative import — the
 * same cross-package pattern the SDK asserted-token tests use
 * (`assertedTokenOxideSandbox.ts`). Resolved by `tsx` at runtime.
 */

import type { AztecAddress } from "@aztec/aztec.js/addresses"
import { EthAddress } from "@aztec/foundation/eth-address"
import { createPublicClient, defineChain, http, type Chain } from "viem"
import { foundry, sepolia } from "viem/chains"

import {
  LocalTEESignerClient,
  RemoteTEESignerClient,
  type ITEESigner,
} from "../../../backend/bridge-relayer/src/tee/index.js"
import type { TeeBackend } from "./config.ts"
import { log } from "./log.ts"

export interface BuildTeeSignerParams {
  teeBackend: TeeBackend
  teeEnclaveUrl?: string
  l1RpcUrl: string
  l1ChainId: number
  /** L1 `TEEPortal` address. */
  portalAddress: `0x${string}`
  /** L2 AssertedToken bridge address (resolved before construction). */
  l2BridgeAddress: AztecAddress
  rollupVersion: bigint
}

function chainFor(l1ChainId: number, l1RpcUrl: string): Chain {
  if (l1ChainId === foundry.id) return foundry
  if (l1ChainId === sepolia.id) return sepolia
  return defineChain({
    id: l1ChainId,
    name: `L1 ${l1ChainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [l1RpcUrl] } },
  })
}

export async function buildBotTeeSigner(params: BuildTeeSignerParams): Promise<ITEESigner> {
  // BridgeContext (@oxide/oxide-lib): l1Portal is a foundation EthAddress,
  // l2Bridge is the AztecAddress of the deployed AssertedToken bridge.
  const bridgeContext = {
    l1Portal: EthAddress.fromString(params.portalAddress),
    l1ChainId: BigInt(params.l1ChainId),
    l2Bridge: params.l2BridgeAddress,
    rollupVersion: params.rollupVersion,
  }

  if (params.teeBackend === "remote") {
    const url = params.teeEnclaveUrl?.trim()
    if (!url) {
      throw new Error(
        "TEE_BACKEND=remote requires TEE_ENCLAVE_HTTP_URL (the enclave HTTP endpoint).",
      )
    }
    const viemClient = createPublicClient({
      chain: chainFor(params.l1ChainId, params.l1RpcUrl),
      transport: http(params.l1RpcUrl, { timeout: 10_000 }),
    })
    log.info("building remote TEE signer", { url, portal: params.portalAddress })
    return await RemoteTEESignerClient.connect(
      url,
      bridgeContext,
      viemClient as never,
      params.portalAddress,
    )
  }

  log.info("building local TEE signer from TEE_SECP_SK", {
    portal: params.portalAddress,
    rollupVersion: params.rollupVersion.toString(),
  })
  return await LocalTEESignerClient.fromEnv(bridgeContext, process.env)
}
