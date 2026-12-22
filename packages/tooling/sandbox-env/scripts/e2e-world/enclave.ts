import { createHash } from "node:crypto"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { DhkemP256HkdfSha256 } from "@hpke/core"
import { computeAttestationUserData } from "@oxide/oxide-lib-tee/attestation/user_data.js"
import { P256PublicKey } from "@oxide/oxide-lib-tee/encryption.js"
import { secpPublicKeyFromPrivateKey } from "@oxide/tee-enclave/libsecp256k1_signer.js"
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"
import { toWorkerData, type EnclaveKeyMaterial } from "@oxide/tee-enclave/worker_data.js"
import { WorkerPool } from "@oxide/tee-enclave/worker_pool.js"

export type Attest = (userData: Buffer) => Promise<Buffer>

const derive = (seed: string, label: string) =>
  createHash("sha256").update(`${seed}:${label}`).digest()

export async function seededKeyMaterial(seed: string, attest: Attest): Promise<EnclaveKeyMaterial> {
  const signingKey = Buffer32.fromBuffer(derive(seed, "signing"))
  const publicKey = secpPublicKeyFromPrivateKey(signingKey)
  const kem = new DhkemP256HkdfSha256()
  const keypair = await kem.deriveKeyPair(Uint8Array.from(derive(seed, "encryption")).buffer)
  const encryptionKeypair = {
    publicKey: P256PublicKey.fromSec1Uncompressed(
      Buffer.from(await kem.serializePublicKey(keypair.publicKey)),
    ),
    privateKey: keypair.privateKey,
  }
  const userData = {
    publicKeyX: publicKey.x,
    publicKeyY: publicKey.y,
    encPubKeyX: encryptionKeypair.publicKey.x,
    encPubKeyY: encryptionKeypair.publicKey.y,
  }
  const attestation = await attest(computeAttestationUserData(userData))
  return { signingKey, encryptionKeypair, attestation: { attestation, userData } }
}

export interface MockEnclave {
  dispatch(payload: Buffer): Promise<string>
  stop(): Promise<void>
}

export async function startMockEnclave(opts: {
  seed: string
  attest: Attest
  workers: number
}): Promise<MockEnclave> {
  const material = await seededKeyMaterial(opts.seed, opts.attest)
  const pool = new WorkerPool(opts.workers, toWorkerData(material, SignatureBudget.create()))
  await pool.start()
  return { dispatch: (payload) => pool.dispatch(payload), stop: () => pool.close() }
}
