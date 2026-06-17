// import { IWebAuthnAPI } from "@obsidion/sdk"
import { type SignReturnType } from "webauthn-p256"
import { p256, secp256r1 } from "@noble/curves/p256"
import { Passkey } from "react-native-passkey"
import type {
  PasskeyCreateRequest,
  PasskeyCreateResult,
  PasskeyGetRequest,
  PasskeyGetResult,
} from "react-native-passkey"
import {
  MSK_PRF_SALT,
  ZERO_AAGUID,
  SECURITY_KEY_AAGUIDS,
  contextualize,
  decodePrfOutput,
  pickPrfSlot,
  normalizeAaguid,
  type PrfSlot,
} from "./mskPrf"
import {
  assertPlatformPrfSupported,
  assertSecurityKeyPrfSupported,
  isSecurityKeyPrfSupported,
} from "./prfOsFloor"
import { PasskeyCreateError } from "./passkeyCreateError"

// RP ID for iOS passkey domain
const PASSKEY_RP_ID = "obsidion.xyz"
const PASSKEY_RP_NAME = "Obsidion Wallet"

/** Both PRF outputs from one dual-salt ceremony, keyed by slot (an authenticator
 * may return only one, so both are optional in RESULTS). */
export type PrfOutputs = { first?: Uint8Array; second?: Uint8Array }

/** Which authenticator a ceremony PRODUCED, detected from the response class. */
export type PasskeyAuthenticatorType = "platform" | "security-key"

/**
 * How a CREATE ceremony is dispatched. `mode` is an INPUT (which controller to
 * invoke) and is deliberately distinct from the DETECTED `authenticatorType`
 * (the OUTPUT, read back from the response class). "combined" presents both a
 * platform passkey and a security key in one iOS sheet (iOS 26.4+; degrades to
 * platform-only below); the two forced variants survive for the gated fallback
 * button, the chained PRF assertion, and tests. Default is "platform" — combined
 * create is not live until the onboarding flip (see plan 003 U3).
 */
export type CreateDispatchMode = "combined" | "platform" | "security-key"

/**
 * How a GET (assertion) ceremony is dispatched. Same INPUT-vs-OUTPUT split as
 * CreateDispatchMode: "combined" is the non-forced `Passkey.get` (iOS 26.4+;
 * degrades to platform-only below) used for fresh-discovery recovery; the forced
 * variants are used by the account-picker recover, the ongoing per-tx signer, and
 * the chained PRF assertion — each of which already KNOWS the credential's type.
 */
export type GetDispatchMode = "combined" | "platform" | "security-key"

// Dispatch a create/get. The platform/security-key variants force a single
// authenticator; `Passkey.create`/`Passkey.get` (non-forced) present the combined
// sheet. Platform PRF is upstream in 3.4.0; the security-key PRF wiring + the
// `obsidionAuthenticatorClass` report are the patch (packages/mobile/patches/).
function dispatchCreate(request: PasskeyCreateRequest, type: PasskeyAuthenticatorType) {
  return type === "security-key" ? Passkey.createSecurityKey(request) : Passkey.createPlatformKey(request)
}
function dispatchGet(request: PasskeyGetRequest, mode: GetDispatchMode) {
  // "combined" only presents both authenticators on iOS 26.4+; below that it
  // degrades to the platform-only controller (a security key is never offered).
  if (mode === "combined" && isSecurityKeyPrfSupported()) return Passkey.get(request)
  return mode === "security-key" ? Passkey.getSecurityKey(request) : Passkey.getPlatformKey(request)
}

/**
 * Read the authenticator class the native delegate reported back, FAIL CLOSED.
 * The class is set per-handler from the matched ASAuthorization*Credential
 * subclass (U1 patch) — NOT the client-influenceable `authenticatorAttachment`.
 * An absent/unknown value must NOT default to "platform" (that would mis-slot a
 * security key and skip the no-backup warning) — it throws. Used at CREATE, where
 * the slot is bound.
 */
function detectAuthenticatorType(obsidionAuthenticatorClass?: string): PasskeyAuthenticatorType {
  if (obsidionAuthenticatorClass === "platform") return "platform"
  if (obsidionAuthenticatorClass === "security-key") return "security-key"
  throw new Error(
    `Passkey ceremony returned no recognizable authenticator class ` +
      `(${JSON.stringify(obsidionAuthenticatorClass)}); refusing to bind an MSK. ` +
      `The native react-native-passkey patch must report obsidionAuthenticatorClass.`,
  )
}

/**
 * Lenient variant for ASSERTIONS (get): returns the detected class or `undefined`.
 * At recover/sign time the slot comes from the PERSISTED record, not the class, so
 * an absent class is not fatal — the caller falls back to the persisted type and
 * fails closed at the R10 address check. (Only the no-synced-entry fresh-discovery
 * case leans on this; a missing class there yields "platform", which fails closed.)
 */
function detectAuthenticatorTypeLenient(
  obsidionAuthenticatorClass?: string,
): PasskeyAuthenticatorType | undefined {
  if (obsidionAuthenticatorClass === "platform") return "platform"
  if (obsidionAuthenticatorClass === "security-key") return "security-key"
  return undefined
}

/** Dual-salt REQUEST eval — both salts are always sent, so both are required. */
type DualSaltEval = { first: Uint8Array; second: Uint8Array }

// WebAuthn PRF extension input. We send BOTH salts in one ceremony so the MSK
// can be bound to whichever slot a browser would reproduce (chosen by provider
// AAGUID at create — see pickPrfSlot): `eval.first = C` (iCloud, 1Password) and
// `eval.second = K(C)` (Google Password Manager). Both salts MUST cross the
// bridge as Uint8Arrays: the iOS path JSON.stringifys the request verbatim, and
// the Swift decoder expects the `{"0":n,...}` shape a Uint8Array serializes to
// (a plain number[] would arrive as a JSON array and fail to decode). iOS < 18
// ignores the extension entirely. `K(C)` is computed once and memoized.
let mskPrfExtensionPromise: Promise<{ prf: { eval: DualSaltEval } }> | undefined
function getMskPrfExtension(): Promise<{ prf: { eval: DualSaltEval } }> {
  if (!mskPrfExtensionPromise) {
    mskPrfExtensionPromise = contextualize(MSK_PRF_SALT).then((second) => ({
      prf: { eval: { first: MSK_PRF_SALT, second } },
    }))
  }
  return mskPrfExtensionPromise
}

// Local IWebAuthnAPI shape — the sdk's legacy services/modules/auth/interfaces.ts
// was deleted in the alpha cleanup; keep this here until the alpha auth flow
// needs a shared interface.
export interface IWebAuthnAPI {
  /**
   * Create returns the SINGLE chosen slot's PRF output (`prfOutput`) plus the
   * slot label (`prfSlot`) and provider `prfAaguid`. The slot is decided here
   * from the attestation AAGUID (fail-closed on unknown providers) because an
   * assertion carries no AAGUID; callers persist `prfSlot`/`prfAaguid`.
   */
  createNewWebauthnCredential(
    name: string,
    opts?: { mode?: CreateDispatchMode; requirePlatformPrf?: boolean },
  ): Promise<{
    userId: string
    credentialId: string
    pubkey: Buffer
    prfOutput?: Uint8Array
    prfSlot?: PrfSlot
    prfAaguid?: string
    authenticatorType: PasskeyAuthenticatorType
  }>
  /**
   * Assertions carry no AAGUID, so they return BOTH slots (`prfOutputs`); the
   * caller selects by the persisted slot.
   */
  recoverWebauthnCredential(
    credentialId?: string,
    expectedPublicKey?: string,
    mode?: GetDispatchMode,
  ): Promise<{
    publicKey: string
    id: string
    userHandle: string
    prfOutputs?: PrfOutputs
    authenticatorType?: PasskeyAuthenticatorType
  }>
  guessPublicKeys(
    credentialId?: string,
    evaluateMskPrf?: boolean,
    mode?: GetDispatchMode,
  ): Promise<{
    signature: SignReturnType
    publicKeys: string[]
    userHandle: string
    prfOutputs?: PrfOutputs
    authenticatorType?: PasskeyAuthenticatorType
  }>
  /**
   * Sign a challenge using passkey. Used by MobileWebAuthnAuthenticator.
   * Optional - only needed for mobile passkey implementations. When
   * `evaluateMskPrf` is set, returns BOTH PRF slots (`prfOutputs`).
   */
  sign?(
    challenge: string,
    credentialId?: string,
    options?: { evaluateMskPrf?: boolean; mode?: GetDispatchMode },
  ): Promise<
    SignReturnType & {
      userHandle: string
      prfOutputs?: PrfOutputs
      authenticatorType?: PasskeyAuthenticatorType
    }
  >
}

/**
 * PasskeyAPIMobile - Implements IWebAuthnAPI using react-native-passkey
 *
 * This is the mobile implementation of WebAuthn/passkey operations.
 * No secret is ever embedded in the passkey (unlike WebAuthnAPIBrowser's
 * user.id scheme): the MSK is derived from the credential's WebAuthn PRF
 * output under the fixed salt in mskPrf.ts.
 */
export class PasskeyAPIMobile implements IWebAuthnAPI {
  /**
   * Create a new passkey credential.
   *
   * `name` becomes the credential's user.name/displayName verbatim — it's
   * what the iOS passkey sheet shows ("passkey for "<name>""), now and on
   * every future sign-in (passkeys can't be renamed after creation). Callers
   * pass the user-facing identity, e.g. "@<usertag>".
   *
   * NOTE: No secret material goes in. The MSK is derived from the
   * credential's WebAuthn PRF output (returned as `prfOutput`); it is never
   * embedded in the passkey itself. `prfOutput` is absent when the
   * authenticator doesn't support PRF (iOS < 18) — the caller decides
   * whether that's fatal.
   */
  async createNewWebauthnCredential(
    name: string,
    opts?: { mode?: CreateDispatchMode; requirePlatformPrf?: boolean },
  ): Promise<{
    userId: string
    credentialId: string
    pubkey: Buffer
    prfOutput?: Uint8Array
    prfSlot?: PrfSlot
    prfAaguid?: string
    authenticatorType: PasskeyAuthenticatorType
  }> {
    const mode: CreateDispatchMode = opts?.mode ?? "platform"
    // "combined" presents both authenticators only on iOS 26.4+; below that it
    // degrades to the platform-only controller (a security key is never offered).
    const useCombined = mode === "combined" && isSecurityKeyPrfSupported()

    // Gate BEFORE minting a credential. Below the floor the authenticator
    // silently ignores PRF and returns no output — the passkey would be created
    // with no derivable MSK and no client-side way to delete it (an orphan).
    //  - A forced security key needs iOS 26.4 (also enforced in the patch).
    //  - A platform create (explicit, OR combined degraded below 26.4) needs iOS
    //    18; signing-key ROTATION passes requirePlatformPrf:false to mint a
    //    replacement signer even below the floor (it reuses the existing MSK).
    //  - A combined create on 26.4+ has both PRFs available → no floor assertion.
    if (mode === "security-key") {
      assertSecurityKeyPrfSupported()
    } else if (!useCombined && opts?.requirePlatformPrf !== false) {
      assertPlatformPrfSupported()
    }

    const challenge = generateRandomChallenge()

    // Random user ID — carries no secret material.
    const userId = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))

    // Pin the attachment only for a forced ceremony; a combined create leaves it
    // open so iOS can offer both. (The native bridge picks the controller from the
    // dispatch, not from this field — keep it honest rather than load-bearing.)
    const requestedAttachment =
      mode === "security-key" ? "cross-platform" : mode === "platform" ? "platform" : undefined

    const request: PasskeyCreateRequest = {
      challenge,
      rp: {
        id: PASSKEY_RP_ID,
        name: PASSKEY_RP_NAME,
      },
      user: {
        id: userId,
        name,
        displayName: name,
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 }, // ES256 (P-256)
        { type: "public-key", alg: -257 }, // RS256
      ],
      authenticatorSelection: {
        ...(requestedAttachment ? { authenticatorAttachment: requestedAttachment } : {}),
        userVerification: "required",
        residentKey: "required",
        requireResidentKey: true,
      },
      attestation: "none", // self-reported AAGUID is sufficient as a provider hint (see pickPrfSlot)
      timeout: 60000,
      // Evaluate the MSK PRF (dual-salt) at registration so the secret can be
      // derived from the credential itself (and regenerated at login).
      extensions: await getMskPrfExtension(),
    }

    const result: PasskeyCreateResult = useCombined
      ? await Passkey.create(request)
      : await dispatchCreate(request, mode === "security-key" ? "security-key" : "platform")

    // Everything past the minted credential is wrapped so that EVERY create-path
    // failure surfaces as a typed `PasskeyCreateError` (the onboarding catch maps
    // it to specific steering copy). The explicit throws below carry their precise
    // `kind`; any other failure here — the CBOR/attestation parse helpers, the
    // strict class detection — is an internal error reachable only after the
    // credential minted, so the outer catch re-points it at `unexpected` carrying
    // the orphan `result.id` + `cause`. (The OS-floor asserts above are NOT wrapped:
    // they keep their actionable "update iOS" copy.)
    try {
      // The wallet learns which authenticator was used by reading the class the
      // delegate matched — NOT the input mode, NOT the client `authenticatorAttachment`.
      // Fail closed on an absent/unknown class (R8). NOTE: this is STRICT for EVERY
      // create (platform included), so it hard-depends on the rebuilt native patch
      // emitting `obsidionAuthenticatorClass`. If the react-native-passkey patch is
      // not re-resolved + rebuilt (the documented `pod install` step after the patch
      // hash changed), EVERY create throws here — by design (an unknown class must
      // not default to platform and mis-slot), so a missing native rebuild is an
      // operational outage, not a logic bug. The outer catch types it `unexpected`.
      const authenticatorType = detectAuthenticatorType(result.obsidionAuthenticatorClass)

      // Parse the attestationObject to extract the public key
      const pubkey = extractPublicKeyFromAttestation(result.response.attestationObject)

      // Decide the PRF slot from the DETECTED class, with a fail-closed class/AAGUID
      // contradiction matrix (R8). A SECURITY KEY's slot is fixed by the TYPE —
      // Apple's security-key path contextualizes K internally → "first" — NOT by the
      // AAGUID, which `attestation:"none"` may zero (so a ZERO AAGUID is allowed).
      // The AAGUID, when surfaced, is a device-acceptance gate. A PLATFORM passkey's
      // slot IS decided by its provider AAGUID, FAIL CLOSED on an unrecognized
      // provider (an orphaned passkey is recoverable; an unreproducible wallet is not).
      const prfAaguid = parseAaguidFromAttestation(result.response.attestationObject)
      let prfSlot: PrfSlot
      if (authenticatorType === "security-key") {
        // Reject a hardware key not measured as YubiKey-5-family. A KNOWN platform
        // provider AAGUID on a security-key class is a contradiction and is rejected
        // by this same gate (it isn't in SECURITY_KEY_AAGUIDS).
        if (prfAaguid !== ZERO_AAGUID && !SECURITY_KEY_AAGUIDS.has(prfAaguid)) {
          throw new PasskeyCreateError("unsupported-security-key", {
            aaguid: prfAaguid,
            credentialId: result.id,
          })
        }
        prfSlot = "first"
      } else {
        // Platform class. Guard the inverse contradiction: a security-key AAGUID on
        // a platform-shaped response would otherwise slot "first" via pickPrfSlot.
        if (prfAaguid !== ZERO_AAGUID && SECURITY_KEY_AAGUIDS.has(prfAaguid)) {
          throw new PasskeyCreateError("unexpected", {
            aaguid: prfAaguid,
            credentialId: result.id,
          })
        }
        // pickPrfSlot stays a pure lower-level function throwing its own Error; we
        // catch it and rethrow the typed unsupported-provider error so mskPrf.ts
        // stays UX-free.
        try {
          prfSlot = pickPrfSlot(prfAaguid)
        } catch (err) {
          throw new PasskeyCreateError("unsupported-provider", {
            aaguid: prfAaguid,
            credentialId: result.id,
            cause: err,
          })
        }
      }

      // Read the CHOSEN slot's PRF output. Some authenticators don't return PRF at
      // registration even when supported (prf-compat's finding — its probe always
      // chains create → get). Fall back to one assertion constrained to the new
      // credential, FORCE-dispatched to the DETECTED authenticator (never a combined
      // get, which could resolve a different credential) and indexing the SAME slot.
      let prfOutput = decodePrfOutput(result.clientExtensionResults?.prf?.results?.[prfSlot])
      if (!prfOutput) {
        try {
          const challenge = "0x" + bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
          const assertion = await this.sign(challenge, result.id, {
            evaluateMskPrf: true,
            mode: authenticatorType, // FORCE the detected authenticator, never combined
          })
          prfOutput = assertion.prfOutputs?.[prfSlot]
        } catch (err) {
          // Security keys usually return PRF only on the chained assertion (not at
          // create). A swallowed failure there would mint a hardware credential the
          // wallet can't use — surface a hard, RETRYABLE error (the key WAS accepted)
          // before the caller treats the enrollment as committed.
          if (authenticatorType === "security-key") {
            throw new PasskeyCreateError("no-prf", {
              aaguid: prfAaguid,
              credentialId: result.id,
              cause: err,
            })
          }
          console.warn("[PasskeyAPIMobile] chained PRF assertion after create failed:", err)
        }
      }

      return {
        userId: name,
        credentialId: result.id,
        pubkey,
        prfOutput,
        prfSlot,
        prfAaguid,
        authenticatorType,
      }
    } catch (err) {
      // Typed errors carry their precise kind — rethrow as-is. Any other failure
      // (CBOR/attestation parse, strict class detection) is internal and reachable
      // only after the credential minted: type it `unexpected` + keep the orphan id.
      if (err instanceof PasskeyCreateError) throw err
      throw new PasskeyCreateError("unexpected", { credentialId: result.id, cause: err })
    }
  }

  /**
   * Recover a WebAuthn credential's public key. Signature recovery on one
   * assertion yields two candidate keys; a second assertion's intersection
   * pins the real one — at the cost of a second passkey system prompt.
   *
   * Pass `expectedPublicKey` (e.g. from the synced passkey-identity map) to
   * skip the second prompt: the matching candidate from a single assertion is
   * the key. Falls back to the two-assertion intersection if the expected key
   * matches neither candidate (stale map entry).
   */
  async recoverWebauthnCredential(
    credentialId?: string,
    expectedPublicKey?: string,
    mode: GetDispatchMode = "platform",
  ): Promise<{
    publicKey: string
    id: string
    userHandle: string
    prfOutputs?: PrfOutputs
    authenticatorType?: PasskeyAuthenticatorType
  }> {
    // Floor, branched by dispatch — platform needs iOS 18, a security key needs
    // iOS 26.4. A "combined" get on 26.4+ has both available; below 26.4 it
    // degrades to platform-only, so the iOS-18 floor applies. (Replaces the
    // previous unconditional platform assertion that would throw "iOS 18 required"
    // on a security-key recover running iOS 26.4.)
    const useCombined = mode === "combined" && isSecurityKeyPrfSupported()
    if (mode === "security-key") {
      assertSecurityKeyPrfSupported()
    } else if (!useCombined) {
      assertPlatformPrfSupported()
    }

    // All assertions evaluate the MSK PRF (dual-salt); both slots come back and
    // are identical for the same credential + salt. The caller selects the slot
    // by the persisted record (an assertion carries no AAGUID).
    const firstPair = await this.guessPublicKeys(credentialId, true, mode)
    credentialId = credentialId ?? firstPair.signature.raw.id

    if (expectedPublicKey) {
      const expected = normalizePubkeyHex(expectedPublicKey)
      const match = firstPair.publicKeys.find((pk) => normalizePubkeyHex(pk) === expected)
      if (match) {
        return {
          publicKey: match,
          id: credentialId,
          userHandle: firstPair.userHandle,
          prfOutputs: firstPair.prfOutputs,
          authenticatorType: firstPair.authenticatorType,
        }
      }
      console.warn(
        "[PasskeyAPIMobile] expected public key matches neither recovered candidate; " +
          "falling back to two-assertion recovery",
      )
    }

    const secondPair = await this.guessPublicKeys(credentialId, true, mode)

    const inter = intersection(firstPair.publicKeys, secondPair.publicKeys)

    if (inter.length !== 1) {
      throw new Error(`Failed to recover public key: found ${inter.length} matches, expected 1`)
    }

    return {
      publicKey: inter[0] as string,
      id: credentialId,
      userHandle: firstPair.userHandle,
      prfOutputs: {
        first: firstPair.prfOutputs?.first ?? secondPair.prfOutputs?.first,
        second: firstPair.prfOutputs?.second ?? secondPair.prfOutputs?.second,
      },
      authenticatorType: firstPair.authenticatorType ?? secondPair.authenticatorType,
    }
  }

  /**
   * Guess possible public keys by signing a random challenge and recovering
   * the public key from the signature.
   */
  async guessPublicKeys(
    credentialId?: string,
    evaluateMskPrf = false,
    mode: GetDispatchMode = "platform",
  ): Promise<{
    signature: SignReturnType
    publicKeys: string[]
    userHandle: string
    prfOutputs?: PrfOutputs
    authenticatorType?: PasskeyAuthenticatorType
  }> {
    const challenge = generateRandomChallenge()
    const signature = await this.sign(challenge, credentialId, { evaluateMskPrf, mode })
    const publicKeys = await this.recoverSecp256r1PublicKeys(signature)

    return {
      signature,
      publicKeys,
      userHandle: signature.userHandle,
      prfOutputs: signature.prfOutputs,
      authenticatorType: signature.authenticatorType,
    }
  }

  /**
   * Sign a challenge using the passkey.
   * Public method used by MobileWebAuthnAuthenticator.
   *
   * @param challenge - The challenge as a hex string (e.g., "0x123..." or "123...")
   * @param credentialId - Optional credential ID to use
   */
  async sign(
    challenge: string,
    credentialId?: string,
    options?: { evaluateMskPrf?: boolean; mode?: GetDispatchMode },
  ): Promise<
    SignReturnType & {
      userHandle: string
      prfOutputs?: PrfOutputs
      authenticatorType?: PasskeyAuthenticatorType
    }
  > {
    // Convert hex challenge to base64url - WebAuthn expects base64url encoded challenges
    // This matches how webauthn-p256's getCredentialSignRequestOptions handles it
    const challengeBytes = hexToBytes(challenge)
    const challengeBase64Url = base64UrlEncode(challengeBytes)

    const request: PasskeyGetRequest = {
      challenge: challengeBase64Url,
      rpId: PASSKEY_RP_ID,
      userVerification: "required",
      timeout: 60000,
      allowCredentials: credentialId ? [{ type: "public-key", id: credentialId }] : undefined,
      extensions: options?.evaluateMskPrf ? await getMskPrfExtension() : undefined,
    }

    const result: PasskeyGetResult = await dispatchGet(request, options?.mode ?? "platform")

    // Parse the response
    const clientDataJSON = base64UrlDecode(result.response.clientDataJSON)
    const clientDataJSONString = new TextDecoder().decode(clientDataJSON)

    const authenticatorDataBytes = base64UrlDecode(result.response.authenticatorData)
    const signatureBytes = base64UrlDecode(result.response.signature)

    // Parse ASN.1 DER signature and normalize to low-S
    const parsedSig = parseAsn1Signature(signatureBytes)

    // Serialize signature to compact hex format (r || s)
    const rHex = parsedSig.r.toString(16).padStart(64, "0")
    const sHex = parsedSig.s.toString(16).padStart(64, "0")
    const signature = `0x${rHex}${sHex}` as `0x${string}`

    const challengeIndex = clientDataJSONString.indexOf('"challenge"')
    const typeIndex = clientDataJSONString.indexOf('"type"')

    // Decode userHandle
    const userHandle = result.response.userHandle
      ? "0x" + bytesToHex(base64UrlDecode(result.response.userHandle))
      : "0x"

    return {
      signature,
      webauthn: {
        authenticatorData: `0x${bytesToHex(authenticatorDataBytes)}` as `0x${string}`,
        clientDataJSON: clientDataJSONString,
        challengeIndex,
        typeIndex,
        userVerificationRequired: true,
      },
      raw: {
        id: result.id,
        rawId: result.rawId,
        type: result.type || "public-key",
      } as any,
      userHandle,
      prfOutputs: {
        first: decodePrfOutput(result.clientExtensionResults?.prf?.results?.first),
        second: decodePrfOutput(result.clientExtensionResults?.prf?.results?.second),
      },
      // Lenient: the class is what the delegate matched (combined get tells us which
      // kind the user picked); absent on an unrebuilt patch → undefined, caller falls
      // back to the persisted type and fails closed at R10.
      authenticatorType: detectAuthenticatorTypeLenient(result.obsidionAuthenticatorClass),
    }
  }

  /**
   * Recover possible public keys from a signature
   */
  private async recoverSecp256r1PublicKeys(
    signature: Pick<SignReturnType, "signature" | "webauthn">,
  ): Promise<string[]> {
    // Hash(clientDataJSON)
    const clientDataJSONBytes = new TextEncoder().encode(signature.webauthn.clientDataJSON)
    const clientDataJSONHash = await sha256(clientDataJSONBytes)

    // Hash(authenticatorData || Hash(clientDataJSON))
    const authenticatorDataBytes = hexToBytes(signature.webauthn.authenticatorData)
    const combined = new Uint8Array(authenticatorDataBytes.length + clientDataJSONHash.length)
    combined.set(authenticatorDataBytes, 0)
    combined.set(clientDataJSONHash, authenticatorDataBytes.length)
    const messageHash = await sha256(combined)

    // Parse signature (remove 0x prefix)
    const sigHex = signature.signature.startsWith("0x")
      ? signature.signature.slice(2)
      : signature.signature
    const sig = secp256r1.Signature.fromCompact(sigHex)

    // Try both recovery bits (0 and 1)
    const publicKeys: string[] = []
    for (let i = 0; i < 2; i++) {
      try {
        const publicKey = sig.addRecoveryBit(i).recoverPublicKey(messageHash)
        // Serialize as uncompressed P-256 public key (04 || x || y)
        const serialized = serializePublicKey(publicKey)
        publicKeys.push(serialized)
      } catch {
        // Recovery with this bit failed, that's ok
      }
    }

    return publicKeys
  }
}

// ============================================================================
// Helper functions
// ============================================================================

function generateRandomChallenge(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return base64UrlEncode(bytes)
}

function base64UrlEncode(bytes: Uint8Array): string {
  const base64 = btoa(String.fromCharCode(...bytes))
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "")
}

function base64UrlDecode(str: string): Uint8Array {
  // Add padding if needed
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/")
  while (base64.length % 4) {
    base64 += "="
  }
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/** Lowercase, no 0x prefix — for pubkey comparison across storage formats. */
function normalizePubkeyHex(pubkey: string): string {
  return (pubkey.startsWith("0x") ? pubkey.slice(2) : pubkey).toLowerCase()
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

function hexToBytes(hex: string): Uint8Array {
  const cleanHex = hex.startsWith("0x") ? hex.slice(2) : hex
  const bytes = new Uint8Array(cleanHex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(cleanHex.substring(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const hashBuffer = await crypto.subtle.digest("SHA-256", data.buffer as ArrayBuffer)
  return new Uint8Array(hashBuffer)
}

function parseAsn1Signature(bytes: Uint8Array): { r: bigint; s: bigint } {
  // ASN.1 DER format: 30 <len> 02 <r_len> <r> 02 <s_len> <s>
  // bytes[0] = 0x30 (SEQUENCE tag)
  // bytes[1] = total length
  // bytes[2] = 0x02 (INTEGER tag for R)
  // bytes[3] = length of R
  const r_len = bytes[3]

  // R value starts at index 4, but may have leading zero if high bit is set
  const r_start = r_len === 33 ? 5 : 4

  // After R: 0x02 (INTEGER tag for S), then S length
  const s_len_offset = 4 + r_len
  const s_len = bytes[s_len_offset + 1]

  // S value starts after the length byte, may have leading zero
  const s_start = s_len === 33 ? s_len_offset + 3 : s_len_offset + 2

  const rBytes = bytes.slice(r_start, r_start + 32)
  const sBytes = bytes.slice(s_start, s_start + 32)

  const r = BigInt("0x" + bytesToHex(rBytes))
  const s = BigInt("0x" + bytesToHex(sBytes))

  // Normalize to low-S form
  const n = p256.CURVE.n
  const normalizedS = s > n / 2n ? n - s : s

  return { r, s: normalizedS }
}

function serializePublicKey(publicKey: any): string {
  // Serialize as P-256 format: x || y (64 bytes = 128 hex chars)
  // Note: Do NOT include the 0x04 prefix - the contract expects only x and y coordinates
  const x = publicKey.x.toString(16).padStart(64, "0")
  const y = publicKey.y.toString(16).padStart(64, "0")
  return `0x${x}${y}`
}

/**
 * Extract public key from CBOR-encoded attestationObject
 *
 * The attestationObject contains:
 * - fmt: attestation format
 * - authData: authenticator data (contains credential public key in COSE format)
 * - attStmt: attestation statement
 *
 * The authData structure:
 * - rpIdHash (32 bytes)
 * - flags (1 byte)
 * - signCount (4 bytes)
 * - attestedCredentialData (variable):
 *   - aaguid (16 bytes)
 *   - credentialIdLength (2 bytes, big-endian)
 *   - credentialId (credentialIdLength bytes)
 *   - credentialPublicKey (COSE_Key format)
 */
function extractPublicKeyFromAttestation(attestationObjectBase64: string): Buffer {
  const attestationObject = base64UrlDecode(attestationObjectBase64)

  // Simple CBOR parsing for the attestationObject map
  // We're looking for the 'authData' key
  const authData = extractAuthDataFromCbor(attestationObject)

  // Parse authData to extract the public key
  // rpIdHash (32) + flags (1) + signCount (4) = 37 bytes
  // Then attestedCredentialData starts if flag bit 6 is set
  const flags = authData[32]
  const hasAttestedCredentialData = (flags & 0x40) !== 0

  if (!hasAttestedCredentialData) {
    throw new Error("No attested credential data in authData")
  }

  // Skip to attestedCredentialData (at offset 37)
  let offset = 37

  // Skip aaguid (16 bytes)
  offset += 16

  // Read credentialIdLength (2 bytes, big-endian)
  const credIdLength = (authData[offset] << 8) | authData[offset + 1]
  offset += 2

  // Skip credentialId
  offset += credIdLength

  // Now we're at the COSE_Key
  const coseKey = authData.slice(offset)

  // Parse COSE_Key to extract x and y coordinates
  const { x, y } = parseCoseKey(coseKey)

  // Return as P-256 format: x || y (64 bytes)
  // Note: Do NOT include the 0x04 prefix - the contract expects only x and y coordinates
  const pubkey = Buffer.alloc(64)
  x.copy(pubkey, 0)
  y.copy(pubkey, 32)

  return pubkey
}

/**
 * Extract the 16-byte AAGUID from a CBOR-encoded attestationObject and return
 * it in canonical `8-4-4-4-12` form. The AAGUID identifies the credential
 * provider and drives the PRF-slot decision (`pickPrfSlot`).
 *
 * Validates that attested credential data is present (the `AT` flag, bit 6 of
 * the flags byte) and that `authData` is long enough to contain the AAGUID,
 * throwing on a malformed attestation rather than coercing garbage — a wrong
 * provider hint here could mis-bind the MSK.
 *
 * authData layout: rpIdHash(32) + flags(1) + signCount(4) = 37, then
 * attestedCredentialData beginning with aaguid(16) at offset 37.
 */
function parseAaguidFromAttestation(attestationObjectBase64: string): string {
  const attestationObject = base64UrlDecode(attestationObjectBase64)
  const authData = extractAuthDataFromCbor(attestationObject)

  const flags = authData[32]
  const hasAttestedCredentialData = (flags & 0x40) !== 0
  if (!hasAttestedCredentialData) {
    throw new Error("No attested credential data (AT flag unset); cannot read AAGUID")
  }
  if (authData.length < 53) {
    throw new Error(`authData too short to contain an AAGUID (got ${authData.length} bytes)`)
  }

  const aaguidBytes = authData.slice(37, 53)
  return normalizeAaguid(bytesToHex(aaguidBytes))
}

/**
 * Extract authData from CBOR-encoded attestationObject
 */
function extractAuthDataFromCbor(cbor: Uint8Array): Uint8Array {
  // Minimal CBOR parsing - attestationObject is a map
  // We're looking for the 'authData' key (which is a byte string)
  // Format: A3 (map of 3 items)
  //   67 'authData' (text string of 8 chars) -> byte string
  //   63 'fmt' (text string of 3 chars) -> text string
  //   67 'attStmt' (text string of 7 chars) -> map

  let offset = 0

  // Check for map marker (A2, A3, A4, etc. or BF for indefinite)
  const mapMarker = cbor[offset++]
  if ((mapMarker & 0xe0) !== 0xa0 && mapMarker !== 0xbf) {
    throw new Error("Invalid CBOR map marker")
  }

  const mapSize = mapMarker === 0xbf ? -1 : mapMarker & 0x1f

  for (let i = 0; mapSize === -1 || i < mapSize; i++) {
    // Check for break marker in indefinite maps
    if (cbor[offset] === 0xff) break

    // Read key (should be text string)
    const keyInfo = cbor[offset++]
    const keyLength = keyInfo & 0x1f
    const key = new TextDecoder().decode(cbor.slice(offset, offset + keyLength))
    offset += keyLength

    if (key === "authData") {
      // Read the value (byte string)
      const valueInfo = cbor[offset++]
      let valueLength: number

      if ((valueInfo & 0x1f) < 24) {
        valueLength = valueInfo & 0x1f
      } else if ((valueInfo & 0x1f) === 24) {
        valueLength = cbor[offset++]
      } else if ((valueInfo & 0x1f) === 25) {
        valueLength = (cbor[offset] << 8) | cbor[offset + 1]
        offset += 2
      } else {
        throw new Error("Unsupported CBOR length encoding")
      }

      return cbor.slice(offset, offset + valueLength)
    } else {
      // Skip this value
      offset = skipCborValue(cbor, offset)
    }
  }

  throw new Error("authData not found in attestationObject")
}

/**
 * Skip a CBOR value
 */
function skipCborValue(cbor: Uint8Array, offset: number): number {
  const info = cbor[offset++]
  const majorType = info >> 5
  let additionalInfo = info & 0x1f

  // Get the length/value
  let length = 0
  if (additionalInfo < 24) {
    length = additionalInfo
  } else if (additionalInfo === 24) {
    length = cbor[offset++]
  } else if (additionalInfo === 25) {
    length = (cbor[offset] << 8) | cbor[offset + 1]
    offset += 2
  } else if (additionalInfo === 26) {
    length =
      (cbor[offset] << 24) | (cbor[offset + 1] << 16) | (cbor[offset + 2] << 8) | cbor[offset + 3]
    offset += 4
  }

  switch (majorType) {
    case 0: // unsigned integer
    case 1: // negative integer
      return offset
    case 2: // byte string
    case 3: // text string
      return offset + length
    case 4: // array
      for (let i = 0; i < length; i++) {
        offset = skipCborValue(cbor, offset)
      }
      return offset
    case 5: // map
      for (let i = 0; i < length; i++) {
        offset = skipCborValue(cbor, offset) // key
        offset = skipCborValue(cbor, offset) // value
      }
      return offset
    case 6: // tag
      return skipCborValue(cbor, offset)
    case 7: // simple/float
      return offset
    default:
      throw new Error(`Unknown CBOR major type: ${majorType}`)
  }
}

/**
 * Parse COSE_Key to extract x and y coordinates
 */
function parseCoseKey(cose: Uint8Array): { x: Buffer; y: Buffer } {
  // COSE_Key for EC2 keys:
  // {
  //   1: 2,        // kty: EC2
  //   3: -7,       // alg: ES256
  //   -1: 1,       // crv: P-256
  //   -2: x_coord, // x
  //   -3: y_coord, // y
  // }

  let offset = 0

  // Check for map marker
  const mapMarker = cose[offset++]
  if ((mapMarker & 0xe0) !== 0xa0) {
    throw new Error("Invalid COSE_Key: expected map")
  }

  const mapSize = mapMarker & 0x1f
  let x: Buffer | null = null
  let y: Buffer | null = null

  for (let i = 0; i < mapSize; i++) {
    // Read key (can be positive or negative integer)
    const keyInfo = cose[offset++]
    let key: number

    if ((keyInfo & 0xe0) === 0x00) {
      // Positive integer
      key = keyInfo & 0x1f
    } else if ((keyInfo & 0xe0) === 0x20) {
      // Negative integer (-1 - n)
      key = -1 - (keyInfo & 0x1f)
    } else {
      throw new Error(`Unexpected COSE key type: ${keyInfo}`)
    }

    // Read value
    const valueInfo = cose[offset++]
    const valueMajorType = valueInfo >> 5
    let valueLength = valueInfo & 0x1f

    if (valueLength === 24) {
      valueLength = cose[offset++]
    }

    if (key === -2 && valueMajorType === 2) {
      // x coordinate (byte string)
      x = Buffer.from(cose.slice(offset, offset + valueLength))
      offset += valueLength
    } else if (key === -3 && valueMajorType === 2) {
      // y coordinate (byte string)
      y = Buffer.from(cose.slice(offset, offset + valueLength))
      offset += valueLength
    } else if (valueMajorType === 0 || valueMajorType === 1) {
      // Integer - no additional data to skip
    } else if (valueMajorType === 2 || valueMajorType === 3) {
      // Byte/text string
      offset += valueLength
    } else {
      throw new Error(`Unsupported COSE value type: ${valueMajorType}`)
    }
  }

  if (!x || !y) {
    throw new Error("COSE_Key missing x or y coordinate")
  }

  return { x, y }
}

/**
 * Find intersection of two arrays
 */
function intersection<T>(arr1: T[], arr2: T[]): T[] {
  return arr1.filter((item) => arr2.includes(item))
}
