/**
 * The wallet's hand-off bridge wire contract (`v: 1`), as the campaign speaks it. The wallet owns
 * the contract (packages/web-wallet/src/bridge/protocol.ts) and its golden fixtures; this copy is
 * the types the campaign posts and the ack it listens for, proven against the wallet's validator
 * in tests/walletBridge.test.ts.
 */

export const BRIDGE_VERSION = 1
export const MATERIAL_TYPE = "handoff-material"
export const ACK_TYPE = "handoff-ack"

export type BridgeMessage = {
  v: typeof BRIDGE_VERSION
  type: typeof MATERIAL_TYPE
  /** Short opaque token the ack echoes. */
  nonce: string
  /** The ceremony time, epoch ms. */
  derivedAt: number
  /** The passkey's relying party; the wallet refuses another. */
  rpId: string
  /** base64url credential id. */
  credentialId: string
  /** Raw 64-byte `x||y` public key, 128 hex, no `0x`. */
  pubkeyHex: string
  /** Master-key candidates by PRF slot, each `0x` + 64 hex. */
  candidates: { first?: string; second?: string }
  /** The transports the creation response reported, omitted when this origin has none. */
  transports?: readonly string[]
}

export type BridgeAck = { v: typeof BRIDGE_VERSION; type: typeof ACK_TYPE; nonce: string }

export function isBridgeAck(input: unknown): input is BridgeAck {
  if (typeof input !== "object" || input === null) return false
  const record = input as Record<string, unknown>
  return record.v === BRIDGE_VERSION && record.type === ACK_TYPE && typeof record.nonce === "string"
}
