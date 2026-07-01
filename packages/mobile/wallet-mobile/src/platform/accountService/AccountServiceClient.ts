/**
 * AccountServiceClient — the mobile client for Obsidion's productionized
 * account-service (a1 gasless onboarding). Drives the five routes against OUR
 * service (base URL from `ACCOUNT_SERVICE_URL` config — NOT the manifest's
 * `accountServiceUrl`, which is oxide's reference service).
 *
 * Every mutating route is App-Attest gated: the client builds a service-namespaced
 * preimage, `sha256`es it, and sends the base64 digest as an Apple assertion in
 * `x-app-attest-assertion`. Two preimages (`SPONSOR`, `BOOTSTRAP`) are keccak
 * fingerprints the backend keeps un-exported, so they are replicated here
 * byte-for-byte and pinned by a parity test against the server.
 *
 * `/attest/key` is the one open route — it consumes a one-time attestation, not
 * an assertion (U4 builds the attestation; this client only relays it).
 */

import { sha256 } from "@aztec/foundation/crypto/sha256"
import { type Hex, encodeAbiParameters, keccak256, parseAbiParameters } from "viem"

import { AppAttest } from "../../../modules/app-attest"
import { fetchWithTimeout } from "../fetchWithTimeout"

/** ERC-4337 v0.8 PackedUserOperation, JSON wire shape (mirrors the backend `UserOpSchema`). */
export interface UserOpJson {
  sender: Hex
  nonce: string
  initCode: Hex
  callData: Hex
  accountGasLimits: Hex
  preVerificationGas: string
  gasFees: Hex
  paymasterAndData: Hex
  signature: Hex
}

export interface BootstrapArgs {
  bootstrap: Hex
  r1Key: { qx: Hex; qy: Hex }
  metadata: Hex
  upgradeSignature: Hex
}

export interface NameClaimResponse {
  signature: Hex
  nonce: string
  deadline: string
}

export interface SponsorResponse {
  /** The canonical op (paymasterAndData filled) — sign + bundle THIS one. */
  userOp: UserOpJson
  userOpHash: Hex
  validUntil: string
  validAfter: string
}

export interface BootstrapResponse {
  account: Hex
  deployed: boolean
}

export interface BundleResponse {
  success: boolean
  transactionHash?: Hex
  [k: string]: unknown
}

// ── App-Attest preimages (byte-identical to the account-service routers) ──────

export const ATTEST_KEY_PREIMAGE = (keyId: string): string => `OBSIDION_ACCT_AUTH_V1:ATTEST:${keyId}`

export const DOMAIN_SIGN_PREIMAGE = (nameHash: string, userAddress: string): string =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${nameHash.toLowerCase()}:${userAddress.toLowerCase()}`

export const PAYMASTER_SPONSOR_PREIMAGE = (fingerprint: string): string =>
  `OBSIDION_ACCT_AUTH_V1:SPONSOR:${fingerprint.toLowerCase()}`

export const BUNDLER_BOOTSTRAP_PREIMAGE = (canonicalHash: string): string =>
  `OBSIDION_ACCT_AUTH_V1:BOOTSTRAP:${canonicalHash.toLowerCase()}`

export const BUNDLER_BUNDLE_PREIMAGE = (userOpHash: string): string =>
  `OBSIDION_ACCT_AUTH_V1:BUNDLE:${userOpHash.toLowerCase()}`

/**
 * Replica of the backend's un-exported `sponsorRequestFingerprint`: a stable hash
 * over the client-controlled unsigned op fields, excluding the server-set
 * paymasterAndData and the account signature. Pinned by the parity test.
 */
export function sponsorRequestFingerprint(op: UserOpJson): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters("address, uint256, bytes, bytes, bytes32, uint256, bytes32"), [
      op.sender,
      BigInt(op.nonce),
      op.initCode,
      op.callData,
      op.accountGasLimits,
      BigInt(op.preVerificationGas),
      op.gasFees,
    ]),
  )
}

/** Replica of the backend's private `bootstrapCanonicalHash` (deploy+upgrade binding). Pinned by the parity test. */
export function bootstrapCanonicalHash(body: BootstrapArgs): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters("address, bytes32, bytes32, bytes, bytes"), [
      body.bootstrap,
      body.r1Key.qx,
      body.r1Key.qy,
      body.metadata,
      body.upgradeSignature,
    ]),
  )
}

/** A typed error carrying the server status so callers can branch (409/502/503). */
export class AccountServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message)
    this.name = "AccountServiceError"
  }
}

const DEFAULT_TIMEOUT_MS = 120_000

export class AccountServiceClient {
  private readonly baseUrl: string
  private readonly timeoutMs: number

  constructor(baseUrl: string, opts: { timeoutMs?: number } = {}) {
    if (!baseUrl) throw new Error("AccountServiceClient: empty baseUrl")
    this.baseUrl = baseUrl.replace(/\/$/, "")
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  /** POST /attest/key — open route; relays the one-time attestation (U4 builds it). No assertion header. */
  async registerKey(req: { keyId: string; attestation: string }): Promise<{ keyId: string }> {
    return this.post("/attest/key", req)
  }

  /** POST /domain/sign — gated; returns the EIP-712 NameClaim. */
  async signDomain(req: { keyId: string; nameHash: Hex; userAddress: Hex }): Promise<NameClaimResponse> {
    const preimage = DOMAIN_SIGN_PREIMAGE(req.nameHash, req.userAddress)
    return this.postGated("/domain/sign", req.keyId, preimage, req)
  }

  /** POST /paymaster/sponsor — gated; the response `userOp` is canonical (sign + bundle THAT). */
  async sponsor(req: { keyId: string; userOp: UserOpJson }): Promise<SponsorResponse> {
    const preimage = PAYMASTER_SPONSOR_PREIMAGE(sponsorRequestFingerprint(req.userOp))
    return this.postGated("/paymaster/sponsor", req.keyId, preimage, req)
  }

  /** POST /bundler/bootstrap — gated; deploy + upgradeToR1 (waits server-side), returns {account, deployed}. */
  async bootstrap(req: { keyId: string } & BootstrapArgs): Promise<BootstrapResponse> {
    const preimage = BUNDLER_BOOTSTRAP_PREIMAGE(bootstrapCanonicalHash(req))
    return this.postGated("/bundler/bootstrap", req.keyId, preimage, req)
  }

  /** POST /bundler/bundle — gated; the preimage binds the sponsor-returned `userOpHash`. */
  async bundle(req: { keyId: string; userOp: UserOpJson; userOpHash: Hex }): Promise<BundleResponse> {
    const preimage = BUNDLER_BUNDLE_PREIMAGE(req.userOpHash)
    return this.postGated("/bundler/bundle", req.keyId, preimage, {
      keyId: req.keyId,
      userOp: req.userOp,
    })
  }

  private async postGated<T>(path: string, keyId: string, preimage: string, body: unknown): Promise<T> {
    const clientDataHash = Buffer.from(sha256(Buffer.from(preimage, "utf-8"))).toString("base64")
    const assertion = await AppAttest.generateAssertion(keyId, clientDataHash)
    return this.post(path, body, { "x-app-attest-assertion": assertion })
  }

  private async post<T>(path: string, body: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
    const res = await fetchWithTimeout(`${this.baseUrl}${path}`, this.timeoutMs, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...extraHeaders },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}) as Record<string, unknown>)
      const message =
        typeof body === "object" && body !== null && "error" in body
          ? String((body as { error: unknown }).error)
          : res.statusText
      throw new AccountServiceError(res.status, message, body)
    }
    return res.json() as Promise<T>
  }
}
