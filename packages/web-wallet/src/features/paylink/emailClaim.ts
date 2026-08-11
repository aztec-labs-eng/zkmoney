/**
 * Email-locked claim glue: a claimer-bound zkJWT proof, from the encrypted cache or via Google
 * OAuth (nonce = poseidon2(preimage, claimer address)) + the in-browser WASM prove. The proof
 * cache persists the user's email + address, so it rides an MSK-derived `EncryptedStorageAdapter`
 * (`ZkJwtStorage` refuses a plain adapter).
 */
import { Fr } from "@aztec/aztec.js/fields"
import { assertJwtEmailMatchesCommitment, PaylinkService, type PaylinkParams } from "@obsidion/sdk"
import {
  EncryptedStorageAdapter,
  ZkJwtService,
  ZkJwtStorage,
  type CachedZkProof,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { MskWebCryptoProvider } from "../../platform/storage/MskWebCryptoProvider"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { signInWithGoogleIdToken } from "./googleAuth"
import { WebZkJwtProver } from "./zkJwtProver"

let service: ZkJwtService | null = null

function zkJwtService(): ZkJwtService {
  service ??= new ZkJwtService({
    prover: new WebZkJwtProver(),
    storage: new ZkJwtStorage(
      new EncryptedStorageAdapter(
        new WebStorageAdapter(),
        new MskWebCryptoProvider(getAuthService()),
      ),
    ),
  })
  return service
}

export type EmailClaimStage = "signing-in" | "proving-jwt"

/** True when this deployment can claim email links in the browser at all. */
export function emailClaimAvailable(): boolean {
  return getConfig().googleClientId !== undefined
}

/**
 * A zkJWT proof bound to `claimerAddress` for this link's email commitment. Cache hit skips OAuth
 * entirely; otherwise the Google id_token (nonce-bound to the claimer) feeds the WASM prover and
 * the result is cached for the week the registry accepts it.
 */
export async function obtainEmailClaimProof(
  claimerAddress: { toString(): string; toBigInt(): bigint },
  params: PaylinkParams,
  onStage?: (stage: EmailClaimStage) => void,
): Promise<CachedZkProof> {
  const commitment = params.commitment?.toString()
  if (!commitment) {
    throw new Error("this email link predates commitment hashes — claim it in the app")
  }
  const caller = claimerAddress.toString()
  const svc = zkJwtService()

  const cached = await svc.matchProofForPaylink(caller, params.paylinkType, commitment)
  if (cached) return cached

  const clientId = getConfig().googleClientId
  if (!clientId) {
    throw new Error("Google sign-in is not configured here — claim this link in the zk.money app")
  }
  onStage?.("signing-in")
  const preimage = Fr.random().toBigInt()
  const nonce = PaylinkService.computeNonce(preimage, claimerAddress.toBigInt())
  const jwt = await signInWithGoogleIdToken(nonce, clientId, params.email)
  try {
    // The claims the registry + circuit check: aud must be in the registry allowlist, iss/jwk
    // must match its seeded keys, email must hash to the link's commitment, iat must be fresh.
    const claims = JSON.parse(atob(jwt.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")))
    console.debug("[emailClaim] id_token claims", {
      iss: claims.iss,
      aud: claims.aud,
      email: claims.email,
      email_verified: claims.email_verified,
      iat: claims.iat,
      nonce: claims.nonce,
      kid: JSON.parse(atob(jwt.split(".")[0]!)).kid,
    })
  } catch {
    console.debug("[emailClaim] could not decode id_token for logging")
  }

  // Wrong-account guard: catches a commitment mismatch before the expensive prove.
  assertJwtEmailMatchesCommitment(jwt, "google", params.commitment!)

  onStage?.("proving-jwt")
  await new Promise<void>((resolve, reject) => {
    svc.proveInBackground(jwt, "google", preimage, caller, {
      onComplete: resolve,
      onError: reject,
    })
  })
  // The prove caches under the proof's own email commitment; a miss here means the signed-in
  // account's email is not the one the link is locked to.
  const proof = await svc.getCachedZkProof(caller, commitment)
  if (!proof) {
    throw new Error(
      "the Google account you signed in with does not match the email this link is locked to",
    )
  }
  return proof
}
