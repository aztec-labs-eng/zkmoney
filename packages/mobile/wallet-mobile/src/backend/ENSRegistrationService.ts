/**
 * ENS Stealth Registration Service
 *
 * Derives stealth keys from the Aztec secret key and registers the user
 * with the ENS gateway for L1 stealth deposit address generation.
 *
 * Registration flow:
 * 1. Derive secp256k1 spending/viewing keypairs from Aztec secret key
 * 2. Extract BIP-32 HD viewing key node (xpriv)
 * 3. Sign registration message with spending private key
 * 4. POST /register to ENS gateway
 */

import { deriveStealthKeys, extractViewingKeyNode } from "@obsidion/l1-bridge"
import { sha256 } from "@aztec/foundation/crypto/sha256"
// @ts-ignore — subpath types not resolved by TS but works at runtime via Metro
import { secp256k1 } from "@noble/curves/secp256k1"

function bigIntToBytes32(value: bigint): Uint8Array {
  const hex = value.toString(16).padStart(64, "0")
  const bytes = new Uint8Array(32)
  for (let i = 0; i < 32; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

const REGISTRATION_DOMAIN = "OBSIDION_ENS_REGISTER:"

export function computeRegistrationMessageHash(
  username: string,
  spendingPublicKey: string,
  l2Address: string,
  viewingKeyNodeXpriv: string,
): Uint8Array {
  const preimage = `${REGISTRATION_DOMAIN}${username}${spendingPublicKey}${l2Address}${viewingKeyNodeXpriv}`
  return sha256(Buffer.from(preimage, "utf-8"))
}

export function signWithSecp256k1(
  privateKey: bigint,
  messageHash: Uint8Array,
  expectedPublicKey: string,
): `0x${string}` {
  const privKeyBytes = bigIntToBytes32(privateKey)
  const raw = secp256k1.sign(messageHash, privKeyBytes)

  const rHex = raw.r.toString(16).padStart(64, "0")
  const sHex = raw.s.toString(16).padStart(64, "0")

  // Determine recovery bit
  const expectedPub = expectedPublicKey.toLowerCase().replace(/^0x/, "")
  let v = 0
  for (const recovery of [0, 1]) {
    const sig = new secp256k1.Signature(raw.r, raw.s).addRecoveryBit(recovery)
    const recovered = sig.recoverPublicKey(messageHash).toHex(true)
    if (recovered === expectedPub) {
      v = recovery
      break
    }
  }

  const vHex = v.toString(16).padStart(2, "0")
  return `0x${rHex}${sHex}${vHex}`
}

export class ENSRegistrationService {
  constructor(private gatewayUrl: string) {}

  async register(secretKey: bigint, username: string, l2Address: string): Promise<void> {
    console.log("[ENSRegistration] Registering:", { username, l2Address, gatewayUrl: this.gatewayUrl })

    // Derive stealth keys from Aztec secret key
    const stealthKeys = deriveStealthKeys(secretKey)
    console.log("[ENSRegistration] Derived spending public key:", stealthKeys.spendingPublicKey)
    const viewingKeyNode = extractViewingKeyNode(stealthKeys.viewingPrivateKey)
    const viewingKeyXpriv = viewingKeyNode.privateExtendedKey

    // Sign registration message
    const messageHash = computeRegistrationMessageHash(
      username,
      stealthKeys.spendingPublicKey,
      l2Address,
      viewingKeyXpriv,
    )
    const signature = signWithSecp256k1(
      stealthKeys.spendingPrivateKey,
      messageHash,
      stealthKeys.spendingPublicKey,
    )

    console.log("[ENSRegistration] Sending POST /register...")
    // POST to ENS gateway
    const res = await fetch(`${this.gatewayUrl}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username,
        spendingPublicKey: stealthKeys.spendingPublicKey,
        l2Address,
        viewingKeyNodeXpriv: viewingKeyXpriv,
        signature,
      }),
    })

    console.log("[ENSRegistration] Response status:", res.status)

    if (!res.ok) {
      // 409 = already registered — not an error
      if (res.status === 409) {
        console.log("[ENSRegistration] User already registered:", username)
        return
      }
      const error = await res.json().catch(() => ({ error: res.statusText }))
      console.error("[ENSRegistration] Error response:", error)
      throw new Error(`ENS registration failed: ${error.error || res.statusText}`)
    }

    console.log("[ENSRegistration] Registered:", username)
  }
}
