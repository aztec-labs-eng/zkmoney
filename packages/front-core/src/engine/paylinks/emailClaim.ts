/**
 * Email-locked claim glue: a claimer-bound zkJWT proof, from the account's sealed proofs or via
 * Google OAuth (nonce = poseidon2(preimage, claimer address)) + the in-browser WASM prove.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  assertJwtEmailMatchesCommitment,
  EmailMismatchError,
  PaylinkService,
  paylinkL1Caller,
  plainUserPayload,
  stablecoinUserPayload,
  type AlphaAuthService,
  type SwappedStablecoinPayout,
} from "@obsidion/sdk"
import { generateZkJwtProof } from "../../core/services/zkJwt/generateZkJwtProof"
import type { ZkJwtProof, ZkJwtProofs } from "../account/zkJwtProofs"
import type { WalletPlatform } from "../page/page"
import { requireTupleField } from "../registration/registrationFacts"
import type { WithdrawalPayout } from "../withdrawals/withdrawalFee"

/** The proof shape the paylink claim submits. */
export interface CachedZkProof {
  vkey: string[]
  proof: string[]
  public_inputs: string[]
  email: string
  provider: "google" | "apple"
}

const claimProof = ({ proof, vkey, publicInputs, metadata }: ZkJwtProof): CachedZkProof => ({
  proof,
  vkey,
  public_inputs: publicInputs,
  email: metadata.email,
  provider: metadata.provider,
})

/** The page an email claim signs in on: its Google client, and the platform's sign-in and provers. */
export interface EmailClaimPage {
  config: { googleClientId?: string }
  platform: Pick<WalletPlatform, "googleSignIn" | "provers">
}

/** What a claim reads its proofs through: its page, the account's key and its sealed proofs. */
export interface EmailClaimOwner {
  page: EmailClaimPage & { platform: Pick<WalletPlatform, "proofSealer"> }
  auth: Pick<AlphaAuthService, "getDerivedKey">
  zkJwtProofs: ZkJwtProofs
}

export type EmailClaimStage = "signing-in" | "proving-jwt"

/** What an email-locked claim proves against: the note's commitment and the lane's email. */
export type EmailLock = { paylinkType: string; commitment?: string; email?: string }

/**
 * The zkJWT `caller` an email link's L1 claim binds: the executor the burn pays and the payload paying `payee`. A burn
 * to its recipient pays the stablecoin withdrawal executor, in DAI or under the planned USDC or USDT `terms`; a swap
 * route's burn pays its escrow through the plain one.
 */
export function emailL1Caller(
  tuple: OxideEnvTuple,
  payee: Address,
  payout: WithdrawalPayout,
  terms?: SwappedStablecoinPayout,
): Promise<Fr> {
  const recipient = EthAddress.fromString(payee)
  return payout === "stablecoin"
    ? paylinkL1Caller({
        executor: EthAddress.fromString(requireTupleField(tuple, "stablecoinWithdrawalExecutor")),
        userPayload: stablecoinUserPayload(recipient, terms),
      })
    : paylinkL1Caller({
        executor: EthAddress.fromString(requireTupleField(tuple, "plainWithdrawalExecutor")),
        userPayload: plainUserPayload(recipient),
      })
}

/**
 * Invoke directly from a click: the popup opens before the first await, so `caller` comes from
 * {@link emailL1Caller} ahead of it. No account/cache access.
 */
export async function obtainEmailL1Proof(
  { config, platform }: EmailClaimPage,
  caller: Fr,
  params: EmailLock,
  onStage: (stage: EmailClaimStage) => void,
  isActive: () => boolean,
  signal?: AbortSignal,
): Promise<CachedZkProof> {
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!params.commitment) throw new Error("This link's escrow has not been read yet — try again")
  const clientId = config.googleClientId
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!clientId) throw new Error("Google sign-in is not configured here")
  const preimage = Fr.random().toBigInt()
  const nonce = PaylinkService.computeNonce(preimage, caller.toBigInt())
  onStage("signing-in")
  const jwt = await platform.googleSignIn.idToken({
    nonce,
    clientId,
    loginHint: params.email,
    signal,
  })
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!isActive()) throw new Error("Cancelled")
  assertJwtEmailMatchesCommitment(jwt, "google", BigInt(params.commitment), params.email)
  onStage("proving-jwt")
  const bundle = await generateZkJwtProof(
    platform.provers.zkJwt,
    jwt,
    "google",
    preimage,
    caller.toString(),
    () => {
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      if (!isActive()) throw new Error("Cancelled")
    },
  )
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!isActive()) throw new Error("Cancelled")
  if (BigInt(bundle.publicInputs[0]!) !== caller.toBigInt()) {
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error("Email proof does not match the withdrawal destination")
  }
  if (BigInt(bundle.publicInputs[2]!) !== BigInt(params.commitment)) {
    throw new EmailMismatchError({ lockedTo: params.email })
  }
  return claimProof(bundle)
}

/**
 * A zkJWT proof bound to `claimerAddress` for this link's email commitment. A saved proof skips
 * OAuth entirely; otherwise the Google id_token (nonce-bound to the claimer) feeds the WASM prover
 * and the proof is saved for the week the registry accepts it.
 */
export async function obtainEmailClaimProof(
  own: EmailClaimOwner,
  claimerAddress: { toString(): string; toBigInt(): bigint },
  params: EmailLock,
  onStage?: (stage: EmailClaimStage) => void,
  signal?: AbortSignal,
): Promise<CachedZkProof> {
  const commitment = params.commitment
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!commitment) throw new Error("This link's escrow has not been read yet — try again")
  const caller = claimerAddress.toString()
  const sealer = own.page.platform.proofSealer(own.auth, "zkjwt-store")

  const saved = await own.zkJwtProofs.find(sealer, caller, commitment)
  if (saved) return claimProof(saved)

  const clientId = own.page.config.googleClientId
  if (!clientId) {
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error("Google sign-in is not configured here — claim this link in the zk.money app")
  }
  onStage?.("signing-in")
  const preimage = Fr.random().toBigInt()
  const nonce = PaylinkService.computeNonce(preimage, claimerAddress.toBigInt())
  const jwt = await own.page.platform.googleSignIn.idToken({
    nonce,
    clientId,
    loginHint: params.email,
    signal,
  })

  // Wrong-account guard: catches a commitment mismatch before the expensive prove.
  assertJwtEmailMatchesCommitment(jwt, "google", BigInt(commitment), params.email)

  // The claims the registry + circuit check: aud must be in the registry allowlist, iss/jwk
  // must match its seeded keys, email must hash to the link's commitment, iat must be fresh.
  onStage?.("proving-jwt")
  const proof = await generateZkJwtProof(
    own.page.platform.provers.zkJwt,
    jwt,
    "google",
    preimage,
    caller,
  )
  await own.zkJwtProofs.save(sealer, proof)
  return claimProof(proof)
}
