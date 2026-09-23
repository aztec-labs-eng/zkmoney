/**
 * Email-locked claim glue: a claimer-bound zkJWT proof, from the encrypted cache or via Google
 * OAuth (nonce = poseidon2(preimage, claimer address)) + the in-browser WASM prove. The proof
 * cache persists the user's email + address, so it rides an MSK-derived `EncryptedStorageAdapter`
 * (`ZkJwtStorage` refuses a plain adapter).
 */
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { getAddress, type Address } from "viem"
import { assertJwtEmailMatchesCommitment, EmailMismatchError, PaylinkService } from "@obsidion/sdk"
import {
  EncryptedStorageAdapter,
  ZkJwtService,
  ZkJwtStorage,
  generateZkJwtProof,
  type CachedZkProof,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { MskWebCryptoProvider } from "../../platform/storage/MskWebCryptoProvider"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { signInWithGoogleIdToken } from "./googleAuth"
import { WebZkJwtProver } from "./zkJwtProver"

const ZKJWT_STORE_DOMAIN = "zkjwt-store"

let service: ZkJwtService | null = null

function zkJwtService(): ZkJwtService {
  service ??= new ZkJwtService({
    prover: new WebZkJwtProver(),
    storage: new ZkJwtStorage(
      new EncryptedStorageAdapter(
        webStorage,
        new MskWebCryptoProvider(getAuthService(), ZKJWT_STORE_DOMAIN),
      ),
    ),
  })
  return service
}

export type EmailClaimStage = "signing-in" | "proving-jwt"

/** What an email-locked claim proves against: the note's commitment and the lane's email. */
export type EmailLock = { paylinkType: string; commitment?: string; email?: string }

/** Invoke directly from a click: the popup opens before the first await. No account/cache access. */
export async function obtainEmailL1Proof(
  recipient: Address,
  params: EmailLock,
  onStage: (stage: EmailClaimStage) => void,
  isActive: () => boolean,
  signal?: AbortSignal,
): Promise<CachedZkProof> {
  if (!params.commitment) throw new Error("This link's escrow has not been read yet — try again")
  const clientId = getConfig().googleClientId
  if (!clientId) throw new Error("Google sign-in is not configured here")
  const caller = EthAddress.fromString(recipient).toField()
  const preimage = Fr.random().toBigInt()
  const nonce = PaylinkService.computeNonce(preimage, caller.toBigInt())
  onStage("signing-in")
  const jwt = await signInWithGoogleIdToken(nonce, clientId, params.email, signal)
  if (!isActive()) throw new Error("Cancelled")
  assertJwtEmailMatchesCommitment(jwt, "google", BigInt(params.commitment), params.email)
  onStage("proving-jwt")
  const bundle = await generateZkJwtProof(
    new WebZkJwtProver(),
    jwt,
    "google",
    preimage,
    caller.toString(),
    () => {
      if (!isActive()) throw new Error("Cancelled")
    },
  )
  if (!isActive()) throw new Error("Cancelled")
  if (BigInt(bundle.publicInputs[0]!) !== caller.toBigInt()) {
    throw new Error("Email proof does not match the withdrawal destination")
  }
  if (BigInt(bundle.publicInputs[2]!) !== BigInt(params.commitment)) {
    throw new EmailMismatchError({ lockedTo: params.email })
  }
  return {
    proof: bundle.proof,
    vkey: bundle.vkey,
    public_inputs: bundle.publicInputs,
    email: bundle.metadata.email,
    provider: "google",
  }
}

/**
 * A zkJWT proof bound to `claimerAddress` for this link's email commitment. Cache hit skips OAuth
 * entirely; otherwise the Google id_token (nonce-bound to the claimer) feeds the WASM prover and
 * the result is cached for the week the registry accepts it.
 */
export async function obtainEmailClaimProof(
  claimerAddress: { toString(): string; toBigInt(): bigint },
  params: EmailLock,
  onStage?: (stage: EmailClaimStage) => void,
): Promise<CachedZkProof> {
  return cachedProofFor(claimerAddress.toString(), claimerAddress.toBigInt(), params, onStage)
}

/**
 * A zkJWT proof bound to `destination`, the Ethereum address a ticket claim exits the link to (the
 * registration SIPA), for this link's email commitment. The escrow's `claim_to_l1` checks the
 * proof's caller against that address, so the caller is the address as a field, exactly as a
 * bearer cash-out binds it. The cache keys its bundles by that caller: a proof made for the L2
 * account never serves this exit, this proof never serves an L2 claim, and a resumed attempt for
 * the same destination and link skips OAuth. The bundle is checked against the destination again
 * on the way out, cached or fresh.
 */
export async function obtainRegistrationExitProof(
  destination: Address,
  params: EmailLock,
  onStage?: (stage: EmailClaimStage) => void,
): Promise<CachedZkProof> {
  const caller = EthAddress.fromString(getAddress(destination)).toField()
  const proof = await cachedProofFor(caller.toString(), caller.toBigInt(), params, onStage)
  if (BigInt(proof.public_inputs[0]!) !== caller.toBigInt()) {
    throw new Error("Email proof does not match the registration address")
  }
  return proof
}

/** The cached-or-proven bundle for one caller, as `ZkJwtService` keys and validates it. */
async function cachedProofFor(
  caller: string,
  callerField: bigint,
  params: EmailLock,
  onStage?: (stage: EmailClaimStage) => void,
): Promise<CachedZkProof> {
  const commitment = params.commitment
  if (!commitment) throw new Error("This link's escrow has not been read yet — try again")
  const svc = zkJwtService()

  const cached = await svc.matchProofForPaylink(caller, params.paylinkType, commitment)
  if (cached) return cached

  const clientId = getConfig().googleClientId
  if (!clientId) {
    throw new Error("Google sign-in is not configured here — claim this link in the zk.money app")
  }
  onStage?.("signing-in")
  const preimage = Fr.random().toBigInt()
  const nonce = PaylinkService.computeNonce(preimage, callerField)
  const jwt = await signInWithGoogleIdToken(nonce, clientId, params.email)

  // Wrong-account guard: catches a commitment mismatch before the expensive prove.
  assertJwtEmailMatchesCommitment(jwt, "google", BigInt(commitment), params.email)

  // The claims the registry + circuit check: aud must be in the registry allowlist, iss/jwk
  // must match its seeded keys, email must hash to the link's commitment, iat must be fresh.
  onStage?.("proving-jwt")
  // A prove still running for another caller would be skipped silently; let it finish first.
  if (svc.isProving) await svc.waitForProof()
  await new Promise<void>((resolve, reject) => {
    svc.proveInBackground(jwt, "google", preimage, caller, {
      onComplete: resolve,
      onError: reject,
    })
  })
  // The prove caches under the proof's own email commitment; a miss here means the signed-in
  // account's email is not the one the link is locked to.
  const proof = await svc.getCachedZkProof(caller, commitment)
  if (!proof) throw new EmailMismatchError({ lockedTo: params.email })
  return proof
}
