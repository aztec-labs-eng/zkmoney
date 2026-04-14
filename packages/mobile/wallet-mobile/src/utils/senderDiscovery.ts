/**
 * Sender Discovery — Mobile sender-side utilities.
 *
 * Handles Ed25519 device key management and transfer announcement signing.
 * The private key is stored in AsyncStorage as hex.
 *
 * Usage:
 *   // During account setup:
 *   await registerDevice(senderAddress, attestation, keyId, serviceUrl)
 *
 *   // After a successful transfer:
 *   await announceTransfer(senderAddress, recipientAddress, serviceUrl)
 */

import { ed25519 } from "@noble/curves/ed25519"
import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex } from "@noble/hashes/utils"
import AsyncStorage from "@react-native-async-storage/async-storage"

// ── Storage ──────────────────────────────────────────────────────────────────

const STORAGE_KEY = "@obsidion/sender-discovery/device-key"

interface StoredDeviceKey {
  privateKeyHex: string
  publicKeyBase64: string
  deviceKeyId: number
}

async function loadDeviceKey(): Promise<StoredDeviceKey | null> {
  const json = await AsyncStorage.getItem(STORAGE_KEY)
  if (!json) return null
  try {
    return JSON.parse(json) as StoredDeviceKey
  } catch {
    return null
  }
}

async function saveDeviceKey(key: StoredDeviceKey): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(key))
}

// ── Registration ─────────────────────────────────────────────────────────────

/**
 * Register this device with the sender-discovery service.
 *
 * Generates an Ed25519 keypair, sends it with the App Attest attestation
 * to POST /register, and stores the returned deviceKeyId locally.
 */
export async function registerDevice(
  senderAddress: string,
  attestation: string,
  keyId: string,
  serviceUrl: string,
): Promise<{ deviceKeyId: number }> {
  const privateKey = ed25519.utils.randomPrivateKey()
  const publicKey = ed25519.getPublicKey(privateKey)
  const publicKeyBase64 = Buffer.from(publicKey).toString("base64")

  const res = await fetch(`${serviceUrl}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      senderAddress: senderAddress.toLowerCase(),
      attestation,
      keyId,
      devicePublicKey: publicKeyBase64,
    }),
  })

  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(`Device registration failed: ${(body as any).error ?? res.status}`)
  }

  const { deviceKeyId } = (await res.json()) as { deviceKeyId: number }

  await saveDeviceKey({
    privateKeyHex: bytesToHex(privateKey),
    publicKeyBase64,
    deviceKeyId,
  })

  console.log(`[SenderDiscovery] Device registered, deviceKeyId: ${deviceKeyId}`)
  return { deviceKeyId }
}

// ── Transfer Announcement ────────────────────────────────────────────────────

/**
 * Announce a transfer to the sender-discovery service.
 *
 * Signs the message with the stored Ed25519 device key and POSTs to the server.
 * Fire-and-forget — errors are logged but don't throw.
 */
export async function announceTransfer(
  senderAddress: string,
  recipientAddress: string,
  serviceUrl: string,
): Promise<void> {
  const deviceKey = await loadDeviceKey()
  if (!deviceKey || !deviceKey.deviceKeyId) {
    console.warn("[SenderDiscovery] No device key registered, skipping announcement")
    return
  }

  const sender = senderAddress.toLowerCase()
  const recipientHash = computeRecipientHash(recipientAddress)

  const message = `OBSIDION_SENDER_DISCOVERY_V1:TRANSFER:${sender}:${recipientHash}`
  const messageBytes = new TextEncoder().encode(message)
  const privateKeyBytes = hexToBytes(deviceKey.privateKeyHex)
  const signature = ed25519.sign(messageBytes, privateKeyBytes)
  const signatureBase64 = Buffer.from(signature).toString("base64")

  const res = await fetch(`${serviceUrl}/transfer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      senderAddress: sender,
      recipientHash,
      deviceKeyId: deviceKey.deviceKeyId,
      signature: signatureBase64,
    }),
  })

  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    console.warn(
      `[SenderDiscovery] Transfer announcement failed: ${(body as any).error ?? res.status}`,
    )
    return
  }

  console.log(`[SenderDiscovery] Transfer announced to ${recipientHash.slice(0, 10)}...`)
}

/**
 * Check if this device has a registered sender-discovery key.
 */
export async function isDeviceRegistered(): Promise<boolean> {
  const key = await loadDeviceKey()
  return key !== null && key.deviceKeyId > 0
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function computeRecipientHash(address: string): string {
  const hash = sha256(new TextEncoder().encode(address.toLowerCase()))
  return bytesToHex(hash)
}

function hexToBytes(hex: string): Uint8Array {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex
  const bytes = new Uint8Array(h.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(h.substring(i * 2, i * 2 + 2), 16)
  }
  return bytes
}
