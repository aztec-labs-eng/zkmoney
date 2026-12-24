/**
 * The sandbox TEE as an enclave: its keys, and its RPC answered in this process, so aztec-relay's
 * relayer can ask it to co-sign a release.
 */
import { randomBytes } from "node:crypto"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { P256PublicKey, generateEncryptionKeypair } from "@oxide/oxide-lib/encryption.js"
import { FrameReader, frame } from "@oxide/oxide-lib/framing.js"
import { secpPublicKeyFromPrivateKey } from "@oxide/tee-enclave/libsecp256k1_signer.js"
import { EnclaveSession, processFrame } from "@oxide/tee-enclave/rpc.js"
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"
import type { EnclaveKeyMaterial } from "@oxide/tee-enclave/worker_data.js"

import { routeOrigin } from "../../lightnode/fetchRoutes.js"

const ECDH_P256 = { name: "ECDH", namedCurve: "P-256" } as const

/** An enclave's keys, before an attestation names them. */
export type EnclaveKeys = Pick<EnclaveKeyMaterial, "signingKey" | "encryptionKeypair">

/** {@link EnclaveKeys} as a snapshot recipe keeps them. */
export interface EnclaveKeysRecipe {
  signingKey: Buffer32
  encryptionKey: JsonWebKey
}

export async function generateEnclaveKeys(): Promise<EnclaveKeys> {
  return { signingKey: Buffer32.random(), encryptionKeypair: await generateEncryptionKeypair() }
}

export async function enclaveKeysRecipe(keys: EnclaveKeys): Promise<EnclaveKeysRecipe> {
  return {
    signingKey: keys.signingKey,
    encryptionKey: await crypto.subtle.exportKey("jwk", keys.encryptionKeypair.privateKey),
  }
}

export async function restoreEnclaveKeys(recipe: EnclaveKeysRecipe): Promise<EnclaveKeys> {
  const { x, y } = recipe.encryptionKey
  if (!x || !y) throw new Error("the enclave's encryption key has no public point")
  const coordinate = (value: string) => Buffer32.fromBuffer(Buffer.from(value, "base64url"))
  return {
    signingKey: recipe.signingKey,
    encryptionKeypair: {
      publicKey: P256PublicKey.fromCoordinates({ x: coordinate(x), y: coordinate(y) }),
      privateKey: await crypto.subtle.importKey("jwk", recipe.encryptionKey, ECDH_P256, true, [
        "deriveBits",
      ]),
    },
  }
}

/** `keys` with `attestation`, the document that commits to them. */
export function attestedEnclave(keys: EnclaveKeys, attestation: Buffer): EnclaveKeyMaterial {
  const publicKey = secpPublicKeyFromPrivateKey(keys.signingKey)
  return {
    ...keys,
    attestation: {
      attestation,
      userData: {
        publicKeyX: publicKey.x,
        publicKeyY: publicKey.y,
        encPubKeyX: keys.encryptionKeypair.publicKey.x,
        encPubKeyY: keys.encryptionKeypair.publicKey.y,
      },
    },
  }
}

/** Serves `enclave`'s RPC in this process, and returns the URL that `fetch` reaches it at. */
export function routeEnclave(enclave: EnclaveKeyMaterial): string {
  const session = new EnclaveSession(enclave, SignatureBudget.create())
  const url = `http://enclave-${randomBytes(4).toString("hex")}.lightnode.invalid`
  routeOrigin(url, async (request) => {
    const [payload] = new FrameReader().push(Buffer.from(await request.arrayBuffer()))
    if (!payload) return new Response("not a request frame\n", { status: 400 })
    return new Response(frame(await processFrame(session, payload)), {
      headers: { "content-type": "application/octet-stream" },
    })
  })
  return url
}
