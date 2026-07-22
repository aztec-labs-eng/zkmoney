/**
 * Thin WebAuthn ceremony seam. `BrowserPasskeyCeremony` is the only module
 * that touches `navigator.credentials`; everything above it (the auth
 * service, signing, pubkey recovery) takes the interface so unit tests can
 * inject a fake and Playwright exercises the real one.
 */

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = ""
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/")
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4)
  const bin = atob(padded)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export type PasskeyCreateRequest = {
  rpId: string
  rpName: string
  userName: string
  /** PRF `eval.first` salt — the browser applies K(·) itself, yielding the canonical value. */
  prfFirstSalt: Uint8Array
}

export type PasskeyCreateResult = {
  credentialId: string // base64url
  pubkey: Uint8Array // 64 bytes, x||y
  prfFirst?: Uint8Array
  authenticatorAttachment?: "platform" | "cross-platform"
}

export type PasskeyAssertRequest = {
  rpId: string
  challenge: Uint8Array
  /** Constrain the OS sheet to these credentials (base64url ids). */
  credentialIds?: string[]
  prfFirstSalt?: Uint8Array
}

export type PasskeyAssertResult = {
  credentialId: string
  prfFirst?: Uint8Array
  /** ASN.1 DER ECDSA signature as returned by WebAuthn. */
  signatureDer: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
}

export interface PasskeyCeremony {
  create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult>
  assert(request: PasskeyAssertRequest): Promise<PasskeyAssertResult>
}

function decodePrf(results: unknown): Uint8Array | undefined {
  const first = (results as { first?: ArrayBuffer | Uint8Array } | undefined)?.first
  if (!first) return undefined
  const bytes = first instanceof Uint8Array ? first : new Uint8Array(first)
  return bytes.length ? bytes : undefined
}

/** SPKI (from `getPublicKey()`) → 64-byte x||y. P-256 SPKI ends with the 65-byte uncompressed point. */
function spkiToRawP256(spki: Uint8Array): Uint8Array {
  const point = spki.slice(-65)
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error("Unexpected SPKI shape: cannot extract uncompressed P-256 point")
  }
  return point.slice(1)
}

export class BrowserPasskeyCeremony implements PasskeyCeremony {
  async create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult> {
    const credential = (await navigator.credentials.create({
      publicKey: {
        rp: { id: request.rpId, name: request.rpName },
        // Random stable identifier; carries NO secret (the PRF only exists after create).
        user: {
          id: crypto.getRandomValues(new Uint8Array(32)),
          name: request.userName,
          displayName: request.userName,
        },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [
          { type: "public-key", alg: -7 }, // ES256 — the only alg the account contract verifies
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: {
          residentKey: "required",
          requireResidentKey: true,
          userVerification: "required", // load-bearing: hmac-secret/PRF keys on UV
        },
        attestation: "none",
        extensions: {
          prf: { eval: { first: request.prfFirstSalt as BufferSource } },
        } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null
    if (!credential) throw new Error("Passkey creation returned no credential")

    const response = credential.response as AuthenticatorAttestationResponse
    if (response.getPublicKeyAlgorithm() !== -7) {
      throw new Error("Passkey was created with a non-ES256 key; the account contract requires P-256")
    }
    const spki = response.getPublicKey()
    if (!spki) throw new Error("Authenticator returned no public key")

    const extensions = credential.getClientExtensionResults() as { prf?: { results?: unknown } }
    return {
      credentialId: credential.id,
      pubkey: spkiToRawP256(new Uint8Array(spki)),
      prfFirst: decodePrf(extensions.prf?.results),
      authenticatorAttachment:
        (credential.authenticatorAttachment as "platform" | "cross-platform" | null) ?? undefined,
    }
  }

  async assert(request: PasskeyAssertRequest): Promise<PasskeyAssertResult> {
    const extensionInputs: Record<string, unknown> = {}
    if (request.prfFirstSalt) {
      extensionInputs.prf = { eval: { first: request.prfFirstSalt as BufferSource } }
    }
    const credential = (await navigator.credentials.get({
      publicKey: {
        rpId: request.rpId,
        challenge: request.challenge as BufferSource,
        userVerification: "required",
        allowCredentials: request.credentialIds?.map((id) => ({
          id: base64UrlToBytes(id) as BufferSource,
          type: "public-key" as const,
        })),
        extensions: Object.keys(extensionInputs).length
          ? (extensionInputs as AuthenticationExtensionsClientInputs)
          : undefined,
      },
    })) as PublicKeyCredential | null
    if (!credential) throw new Error("Passkey assertion returned no credential")

    const response = credential.response as AuthenticatorAssertionResponse
    const extensions = credential.getClientExtensionResults() as {
      prf?: { results?: unknown }
    }
    return {
      credentialId: credential.id,
      prfFirst: decodePrf(extensions.prf?.results),
      signatureDer: new Uint8Array(response.signature),
      authenticatorData: new Uint8Array(response.authenticatorData),
      clientDataJSON: new Uint8Array(response.clientDataJSON),
    }
  }
}
