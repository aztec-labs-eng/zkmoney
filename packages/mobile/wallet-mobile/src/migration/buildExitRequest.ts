/**
 * Assemble the `ExitBundleRequest` (U2) from device state: the frozen manifest
 * entry (portal + version), the account + TEE keys, the L2 token, and the SIPA
 * stealth L1 recipient. Pure function of injected values (KTD4) — the request is
 * held in memory for one run and never persisted.
 */
import type { ExitBundleRequest, GenerationManifestEntry } from "@obsidion/core/types"

// The exit-bundle wire version enforced by the front-core codec + golden vector.
// See v4StackDeps.ts (inlined, not imported, per the codec's copy-portability convention).
const WIRE_PROTOCOL_VERSION = 4

export interface ExitRequestInputs {
  /** The frozen generation manifest entry (carries portal + version). */
  frozen: GenerationManifestEntry
  /** L2 AssertedToken address (0x 32-byte hex) — not carried by the manifest entry. */
  l2TokenAddress: string
  /** Account secret key, 0x-prefixed Fr hex. */
  secretKey: string
  /** ECDSA k256 signing key, hex WITHOUT 0x (matches the migration handoff). */
  signingKey: string
  /** Expected v4 account address, 0x 32-byte hex. */
  accountAddress: string
  /** LocalTeeSigner secret, 0x-prefixed Buffer32 hex. */
  teeSecretKey: string
  /** SIPA stealth L1 recipient of the exited ERC20 (0x, 20 bytes). */
  l1Recipient: string
  nodeUrl: string
  l1RpcUrl: string
  l1ChainId: number
}

const required = (label: string, v: string | undefined | null): string => {
  if (!v) throw new Error(`buildExitBundleRequest: missing ${label}`)
  return v
}

export function buildExitBundleRequest(inputs: ExitRequestInputs): ExitBundleRequest {
  const { frozen } = inputs
  if (frozen.status !== "frozen") {
    throw new Error(`buildExitBundleRequest: generation ${frozen.version} is not frozen`)
  }
  return {
    protocolVersion: WIRE_PROTOCOL_VERSION,
    type: "exit-request",
    secretKey: required("secretKey", inputs.secretKey),
    signingKey: required("signingKey", inputs.signingKey),
    accountAddress: required("accountAddress", inputs.accountAddress),
    teeSecretKey: required("teeSecretKey", inputs.teeSecretKey),
    nodeUrl: required("nodeUrl", inputs.nodeUrl),
    l1RpcUrl: required("l1RpcUrl", inputs.l1RpcUrl),
    l1ChainId: inputs.l1ChainId,
    rollupVersion: String(frozen.version),
    portalAddress: required("portalAddress", frozen.portalAddress),
    l2TokenAddress: required("l2TokenAddress", inputs.l2TokenAddress),
    l1Recipient: required("l1Recipient", inputs.l1Recipient),
    processorTip: "0",
  }
}
