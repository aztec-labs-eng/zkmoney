// The E2E world's mock enclave: tee-enclave's worker pool behind keys derived from a seed, with no TCP server.
// A copy of how tee-enclave's startEnclave and createEnclaveKeyMaterial build it. Oxide cannot take the seed or the
// in-process start, because any change to the enclave's sources changes its image's PCR0
// (internal-docs/conventions/dependency-patches.md).
import { createHash } from "node:crypto"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { computeAttestationUserData } from "@oxide/oxide-lib-tee/attestation/user_data.js"
import { EncryptionPublicKey } from "@oxide/oxide-lib-tee/encryption.js"
import { secpPublicKeyFromPrivateKey } from "@oxide/tee-enclave/libsecp256k1_signer.js"
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"
import { toWorkerData, type EnclaveKeyMaterial } from "@oxide/tee-enclave/worker_data.js"
import { WorkerPool } from "@oxide/tee-enclave/worker_pool.js"
import * as HPKE from "hpke"

export type Attest = (userData: Buffer) => Promise<Buffer>

const derive = (seed: string, label: string) =>
  createHash("sha256").update(`${seed}:${label}`).digest()

/** The keys tee-enclave generates at boot, derived from `seed`, and their attestation. */
export async function seededKeyMaterial(seed: string, attest: Attest): Promise<EnclaveKeyMaterial> {
  const signingKey = Buffer32.fromBuffer(derive(seed, "signing"))
  const publicKey = secpPublicKeyFromPrivateKey(signingKey)
  // oxide-lib-tee's HPKE suite with the runtime's native MLKEM1024-P384, as the enclave generates its key.
  const suite = new HPKE.CipherSuite(
    HPKE.KEM_MLKEM1024_P384,
    HPKE.KDF_HKDF_SHA384,
    HPKE.AEAD_AES_256_GCM,
  )
  const keypair = await suite.DeriveKeyPair(derive(seed, "encryption"), false)
  const encryptionKeypair = {
    publicKey: EncryptionPublicKey.fromBuffer(await suite.SerializePublicKey(keypair.publicKey)),
    privateKey: keypair.privateKey as CryptoKey,
  }
  const userData = {
    publicKeyX: publicKey.x,
    publicKeyY: publicKey.y,
    encryptionPublicKey: encryptionKeypair.publicKey,
  }
  const attestation = await attest(computeAttestationUserData(userData))
  return { signingKey, encryptionKeypair, attestation: { attestation, userData } }
}

/** A running mock enclave: its request dispatch and its shutdown. */
export interface MockEnclave {
  dispatch(payload: Buffer): Promise<string>
  stop(): Promise<void>
}

/** tee-enclave's runtime with seeded keys and `workers` request workers, dispatched in process. */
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
