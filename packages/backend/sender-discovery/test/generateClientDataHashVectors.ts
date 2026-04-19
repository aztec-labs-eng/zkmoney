/**
 * Reference implementation that emits canonical clientDataHash test vectors
 * for Appendix C.1 / C.2 / C.3 of PRIVACY_REFACTOR_PLAN_V2.md.
 *
 * Usage: `pnpm tsx test/generateClientDataHashVectors.ts`
 *
 * The iOS engineer implements the equivalent Swift routine in the mobile
 * client and MUST produce the exact same bytes. If the two implementations
 * disagree on any hex, the spec is ambiguous — fix the spec before shipping
 * either side.
 */

import { createHash } from "node:crypto"
import {
  buildRegisterHash,
  buildTransferHash,
  buildRevokeHash,
} from "../src/appAttest/clientDataHash.js"

// ── Canonical inputs ─────────────────────────────────────────────────────────

// A plausible-looking but fake App Attest key ID. Real ones are SHA-256 of the
// attested public key, base64-padded — 44 chars total, ending in '='.
const APP_ATTEST_KEY_ID = "X95B7WBbBfIi+D3p/Q/FakYjk1eqtPiQGSB5yhCQ8H0="

// A plausible-looking recipient hash: SHA-256 of a domain-separated L2 address.
// Lowercase hex, 64 chars (§C.2). This exact value is not tied to any real
// account — it's just deterministic bytes for the vector.
const RECIPIENT_HASH =
  "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90"

// A plausible-looking encryptedSender blob (base64 of random-ish bytes). The
// real wire value is Grumpkin-ECDH ciphertext; for the vector only the UTF-8
// bytes of the base64 string matter (§C.2).
const ENCRYPTED_SENDER =
  "A1mB+QfVxXfR5oX2s6S4rNnE0tL8eKp9jYwHcCoZmBQkNQEBAgMEBQYHCAkKCwwN"

// Canonical app version (§4.5).
const APP_VERSION = "2.14.3"

// All three tags exercised for completeness.
const NETWORKS = ["sandbox", "testnet", "mainnet"] as const

// ── Emit vectors ─────────────────────────────────────────────────────────────

interface Vector {
  label: string
  inputs: Record<string, string>
  outputs: Record<string, string>
}

function hex(buf: Buffer): string {
  return buf.toString("hex")
}

function buildRegisterVector(network: "sandbox" | "testnet" | "mainnet"): Vector {
  const hash = buildRegisterHash({
    network,
    appVersion: APP_VERSION,
    appAttestKeyId: APP_ATTEST_KEY_ID,
  })
  const preimage = Buffer.concat([
    Buffer.from("OBSIDION_SENDER_DISCOVERY_V2:REGISTER:", "utf-8"),
    Buffer.from(network, "utf-8"),
    Buffer.from(":", "utf-8"),
    Buffer.from(APP_VERSION, "utf-8"),
    Buffer.from(":", "utf-8"),
    Buffer.from(APP_ATTEST_KEY_ID, "utf-8"),
  ])
  return {
    label: `register [${network}]`,
    inputs: {
      network,
      appVersion: APP_VERSION,
      appAttestKeyId: APP_ATTEST_KEY_ID,
    },
    outputs: {
      preimage_hex: hex(preimage),
      preimage_len: String(preimage.length),
      clientDataHash_register: hex(hash),
    },
  }
}

function buildTransferVector(network: "sandbox" | "testnet" | "mainnet"): Vector {
  const hash = buildTransferHash({
    network,
    appVersion: APP_VERSION,
    recipientHash: RECIPIENT_HASH,
    encryptedSender: ENCRYPTED_SENDER,
  })
  const innerHash = createHash("sha256")
    .update(Buffer.from(ENCRYPTED_SENDER, "utf-8"))
    .digest()
  const preimage = Buffer.concat([
    Buffer.from("OBSIDION_SENDER_DISCOVERY_V2:TRANSFER:", "utf-8"),
    Buffer.from(network, "utf-8"),
    Buffer.from(":", "utf-8"),
    Buffer.from(APP_VERSION, "utf-8"),
    Buffer.from(":", "utf-8"),
    Buffer.from(RECIPIENT_HASH, "utf-8"),
    innerHash,
  ])
  return {
    label: `transfer [${network}]`,
    inputs: {
      network,
      appVersion: APP_VERSION,
      recipientHash: RECIPIENT_HASH,
      encryptedSender: ENCRYPTED_SENDER,
    },
    outputs: {
      innerHash_sha256_encryptedSender_utf8: hex(innerHash),
      preimage_hex: hex(preimage),
      preimage_len: String(preimage.length),
      clientDataHash_transfer: hex(hash),
    },
  }
}

function buildRevokeVector(network: "sandbox" | "testnet" | "mainnet"): Vector {
  const hash = buildRevokeHash({
    network,
    appVersion: APP_VERSION,
    appAttestKeyId: APP_ATTEST_KEY_ID,
  })
  const preimage = Buffer.concat([
    Buffer.from("OBSIDION_SENDER_DISCOVERY_V2:REVOKE:", "utf-8"),
    Buffer.from(network, "utf-8"),
    Buffer.from(":", "utf-8"),
    Buffer.from(APP_VERSION, "utf-8"),
    Buffer.from(":", "utf-8"),
    Buffer.from(APP_ATTEST_KEY_ID, "utf-8"),
  ])
  return {
    label: `revoke [${network}]`,
    inputs: {
      network,
      appVersion: APP_VERSION,
      appAttestKeyId: APP_ATTEST_KEY_ID,
    },
    outputs: {
      preimage_hex: hex(preimage),
      preimage_len: String(preimage.length),
      clientDataHash_revoke: hex(hash),
    },
  }
}

const vectors: Vector[] = []
for (const n of NETWORKS) {
  vectors.push(buildRegisterVector(n))
  vectors.push(buildTransferVector(n))
  vectors.push(buildRevokeVector(n))
}

// ── Render ───────────────────────────────────────────────────────────────────

console.log(JSON.stringify(vectors, null, 2))
