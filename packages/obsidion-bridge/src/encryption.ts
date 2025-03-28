import { gcm } from "@noble/ciphers/aes"
import { bytesToHex, utf8ToBytes } from "@noble/ciphers/utils"

async function sha256Truncate(topic: string): Promise<Uint8Array> {
  const encoder = new TextEncoder()
  const data = encoder.encode(topic)
  const hashBuffer = await crypto.subtle.digest("SHA-256", data)
  const fullHashArray = new Uint8Array(hashBuffer)
  const truncatedHashArray = fullHashArray.slice(0, 12)
  return truncatedHashArray
}

export async function generateECDHKeyPair() {
  const secp256k1 = await import("@noble/secp256k1")
  const privKey = secp256k1.utils.randomPrivateKey()
  const pubKey = secp256k1.getPublicKey(privKey)
  return {
    privateKey: privKey,
    publicKey: pubKey,
  }
}

export async function getSharedSecret(privateKey: Uint8Array, publicKey: Uint8Array) {
  const secp256k1 = await import("@noble/secp256k1")
  const sharedSecret = secp256k1.getSharedSecret(privateKey, publicKey)
  return sharedSecret.slice(0, 32)
}

export async function encrypt(message: string, sharedSecret: Uint8Array, topic: string) {
  console.log(
    `[ENCRYPT] Starting encryption for topic: ${topic}, message length: ${message.length}, sharedSecret: ${sharedSecret}, sharedSecret length: ${sharedSecret.length}`,
  )

  // Nonce must be 12 bytes
  console.log("[ENCRYPT] Computing nonce...")
  const nonce = await sha256Truncate(topic)
  console.log(`[ENCRYPT] Nonce computed: ${bytesToHex(nonce)}`)
  // Create AES-GCM instance
  console.log("[ENCRYPT] Creating AES-GCM cipher...")
  const aes = gcm(sharedSecret, nonce)
  console.log("[ENCRYPT] AES-GCM cipher created")
  const data = utf8ToBytes(message)
  const ciphertext = aes.encrypt(data)
  console.log(`[ENCRYPT] Encryption successful, ciphertext length: ${ciphertext.length}`)
  return ciphertext
}

export async function decrypt(
  ciphertext: Uint8Array,
  sharedSecret: Uint8Array,
  topic: string,
): Promise<string> {
  console.log(
    `[DECRYPT] Starting decryption for topic: ${topic}, ciphertext length: ${ciphertext.length}, sharedSecret: ${sharedSecret}, sharedSecret length: ${sharedSecret.length}`,
  )
  try {
    // Nonce must be 12 bytes
    console.log("[DECRYPT] Computing nonce...")
    const nonce = await sha256Truncate(topic)
    console.log(`[DECRYPT] Nonce computed: ${bytesToHex(nonce)}`)

    // Create AES-GCM instance
    console.log("[DECRYPT] Creating AES-GCM cipher...")
    const aes = gcm(sharedSecret, nonce)
    console.log("[DECRYPT] AES-GCM cipher created")

    // Decrypt data
    console.log("[DECRYPT] Starting decryption...")
    const data = aes.decrypt(ciphertext)
    console.log(`[DECRYPT] Decryption successful, result length: ${data.length} bytes`)

    // Convert to string
    console.log("[DECRYPT] Converting to string...")
    const dataString = new TextDecoder().decode(data)
    console.log(`[DECRYPT] Conversion complete, string length: ${dataString.length} chars`)

    // Validate that the result is valid JSON
    try {
      JSON.parse(dataString)
      console.log("[DECRYPT] Successfully parsed result as JSON")
    } catch (e) {
      console.warn("[DECRYPT] Warning: Decrypted result is not valid JSON", e)
      // Still return the string, as it might be some other format
    }

    return dataString
  } catch (error: any) {
    console.error(`[DECRYPT] Error during decryption: ${error.message}`, error)
    throw new Error(`Decryption failed: ${error.message}`)
  } finally {
    console.log("[DECRYPT] Decryption function completed")
  }
}
