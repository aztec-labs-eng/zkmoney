/**
 * AccountServiceClient — drives Obsidion's account-service (a1 gasless onboarding)
 * routes. Every mutating route is attestation-gated: the client builds a
 * service-namespaced preimage, `sha256`es it, and sends the digest's assertion in
 * `x-app-attest-assertion`. How the assertion is produced is platform-specific
 * (App Attest on iOS), so it is injected via `AssertionProvider`; `testMode`
 * clients (web on sandbox, where the server gate is a pass-through) send none.
 *
 * The `SPONSOR` / `DEPLOY` preimages are keccak fingerprints the backend keeps
 * un-exported, replicated here byte-for-byte and pinned by a parity test against
 * the server.
 */

import { sha256 } from "@aztec/foundation/crypto/sha256"
import { type Hex, encodeAbiParameters, keccak256, parseAbiParameters } from "viem"

/** Produces the platform attestation assertion over a base64 clientDataHash. */
export interface AssertionProvider {
  generateAssertion(keyId: string, clientDataHashB64: string): Promise<string>
}

/**
 * Signs gated requests with a session credential — the browser path, where no platform attestation
 * exists. `subject` is what the server re-derives from the session and matches against the `keyId`
 * in the body, so it is the value callers must pass as `keyId`.
 */
export interface SessionCredentialProvider {
  readonly subject: string
  /** Headers proving this request: a signature over the raw clientDataHash plus a fresh counter. */
  authorize(clientDataHash: Uint8Array): Promise<Record<string, string>>
}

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

export interface DeployArgs {
  bootstrap: Hex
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

export interface DeployResponse {
  account: Hex
  deployed: boolean
  /** Async mode: the deploy tx is submitted, not yet mined. Absent on a legacy-shaped response. */
  pending?: boolean
  txHash?: Hex
}

export interface BundleResponse {
  success?: boolean
  txHash?: Hex
  /** Async mode (202): submitted, receipt not awaited. Absent on a legacy-shaped response. */
  pending?: boolean
  [k: string]: unknown
}

export interface StatusResponse {
  deployed: boolean
  registered: boolean
}

export interface BundlerInfoResponse {
  bundlerEOA: Hex
  /** Build sponsored ops with gasFees at/above this; the sponsor rejects below it. */
  userOpGasFeesFloor?: { maxFeePerGas: string; maxPriorityFeePerGas: string }
  [k: string]: unknown
}

// ── Attestation preimages (byte-identical to the account-service routers) ─────

export const ATTEST_KEY_PREIMAGE = (keyId: string): string =>
  `OBSIDION_ACCT_AUTH_V1:ATTEST:${keyId}`

export const DOMAIN_SIGN_PREIMAGE = (nameHash: string, userAddress: string): string =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${nameHash.toLowerCase()}:${userAddress.toLowerCase()}`

export const PAYMASTER_SPONSOR_PREIMAGE = (fingerprint: string): string =>
  `OBSIDION_ACCT_AUTH_V1:SPONSOR:${fingerprint.toLowerCase()}`

export const BUNDLER_DEPLOY_PREIMAGE = (canonicalHash: string): string =>
  `OBSIDION_ACCT_AUTH_V1:DEPLOY:${canonicalHash.toLowerCase()}`

export const BUNDLER_BUNDLE_PREIMAGE = (userOpHash: string): string =>
  `OBSIDION_ACCT_AUTH_V1:BUNDLE:${userOpHash.toLowerCase()}`

/**
 * Replica of the backend's un-exported `sponsorRequestFingerprint`: a stable hash
 * over the client-controlled unsigned op fields, excluding the server-set
 * paymasterAndData and the account signature. Pinned by the parity test.
 */
export function sponsorRequestFingerprint(op: UserOpJson): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters("address, uint256, bytes, bytes, bytes32, uint256, bytes32"),
      [
        op.sender,
        BigInt(op.nonce),
        op.initCode,
        op.callData,
        op.accountGasLimits,
        BigInt(op.preVerificationGas),
        op.gasFees,
      ],
    ),
  )
}

/** Replica of the backend's private `deployCanonicalHash` (binds the bootstrap address). Pinned by the parity test. */
export function deployCanonicalHash(body: DeployArgs): Hex {
  return keccak256(encodeAbiParameters(parseAbiParameters("address"), [body.bootstrap]))
}

/** A typed error carrying the server status so callers can branch (409/502/503). */
export class AccountServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
    /** Parsed `Retry-After` seconds (429/503), so callers back off for at least as long as the server asked. */
    readonly retryAfterSec?: number,
  ) {
    super(message)
    this.name = "AccountServiceError"
  }
}

const DEFAULT_TIMEOUT_MS = 120_000

export class AccountServiceClient {
  private readonly baseUrl: string
  private readonly timeoutMs: number
  private readonly testMode: boolean
  private readonly assertionProvider?: AssertionProvider
  private readonly sessionProvider?: SessionCredentialProvider

  constructor(
    baseUrl: string,
    opts: {
      timeoutMs?: number
      testMode?: boolean
      assertionProvider?: AssertionProvider
      sessionProvider?: SessionCredentialProvider
    } = {},
  ) {
    if (!baseUrl) throw new Error("AccountServiceClient: empty baseUrl")
    if (!opts.testMode && !opts.assertionProvider && !opts.sessionProvider) {
      throw new Error(
        "AccountServiceClient: an assertionProvider or sessionProvider is required outside testMode",
      )
    }
    this.baseUrl = baseUrl.replace(/\/$/, "")
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.testMode = opts.testMode ?? false
    this.assertionProvider = opts.assertionProvider
    this.sessionProvider = opts.sessionProvider
  }

  /** The subject gated calls must carry as `keyId`, when a session credential is in use. */
  get subject(): string | undefined {
    return this.sessionProvider?.subject
  }

  /** POST /attest/key — open route; relays the one-time attestation. No assertion header. */
  async registerKey(req: { keyId: string; attestation: string }): Promise<{ keyId: string }> {
    return this.post("/attest/key", req)
  }

  /** POST /domain/sign — gated; returns the EIP-712 NameClaim. */
  async signDomain(req: {
    keyId: string
    nameHash: Hex
    userAddress: Hex
  }): Promise<NameClaimResponse> {
    const preimage = DOMAIN_SIGN_PREIMAGE(req.nameHash, req.userAddress)
    return this.postGated("/domain/sign", req.keyId, preimage, req)
  }

  /** POST /paymaster/sponsor — gated; the response `userOp` is canonical (sign + bundle THAT). */
  async sponsor(req: { keyId: string; userOp: UserOpJson }): Promise<SponsorResponse> {
    const preimage = PAYMASTER_SPONSOR_PREIMAGE(sponsorRequestFingerprint(req.userOp))
    return this.postGated("/paymaster/sponsor", req.keyId, preimage, req)
  }

  /**
   * POST /bundler/deploy — gated; idempotent CREATE2 deploy. `wait:false` asks for submit-only
   * (honored only when the server has async enabled — a legacy-shaped response means the
   * deploy completed synchronously).
   */
  async deploy(req: { keyId: string; wait?: boolean } & DeployArgs): Promise<DeployResponse> {
    const preimage = BUNDLER_DEPLOY_PREIMAGE(deployCanonicalHash({ bootstrap: req.bootstrap }))
    return this.postGated("/bundler/deploy", req.keyId, preimage, req)
  }

  /** POST /bundler/bundle — gated; the preimage binds the sponsor-returned `userOpHash`. */
  async bundle(req: {
    keyId: string
    userOp: UserOpJson
    userOpHash: Hex
    wait?: boolean
  }): Promise<BundleResponse> {
    const preimage = BUNDLER_BUNDLE_PREIMAGE(req.userOpHash)
    return this.postGated("/bundler/bundle", req.keyId, preimage, {
      keyId: req.keyId,
      userOp: req.userOp,
      ...(req.wait === undefined ? {} : { wait: req.wait }),
    })
  }

  /** GET /bundler/status — open; chain-derived registration progress (the resume poll target). */
  async status(req: { account: Hex; nameHash: Hex }): Promise<StatusResponse> {
    return this.get(`/bundler/status?account=${req.account}&nameHash=${req.nameHash}`)
  }

  /** GET /bundler/info — open; carries the advertised userOp gasFees floor. */
  async bundlerInfo(): Promise<BundlerInfoResponse> {
    return this.get("/bundler/info")
  }

  private async postGated<T>(
    path: string,
    keyId: string,
    preimage: string,
    body: unknown,
  ): Promise<T> {
    if (this.testMode) return this.post(path, body)

    const clientDataHash = sha256(Buffer.from(preimage, "utf-8"))
    if (this.sessionProvider) {
      return this.post(path, body, await this.sessionProvider.authorize(clientDataHash))
    }
    const assertion = await this.assertionProvider!.generateAssertion(
      keyId,
      Buffer.from(clientDataHash).toString("base64"),
    )
    return this.post(path, body, { "x-app-attest-assertion": assertion })
  }

  private async post<T>(
    path: string,
    body: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    const res = await this.fetchWithTimeout(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...extraHeaders },
      body: JSON.stringify(body),
    })
    return this.parse(res)
  }

  private async get<T>(path: string): Promise<T> {
    return this.parse(await this.fetchWithTimeout(`${this.baseUrl}${path}`, { method: "GET" }))
  }

  /** On abort the fetch rejects, and the caller treats it like any other transient network failure. */
  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      return await fetch(url, { ...init, signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }
  }

  private async parse<T>(res: Response): Promise<T> {
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}) as Record<string, unknown>)
      const message =
        typeof errBody === "object" && errBody !== null && "error" in errBody
          ? String((errBody as { error: unknown }).error)
          : res.statusText
      const retryAfterRaw = res.headers.get("Retry-After")
      const retryAfterSec = retryAfterRaw !== null && /^\d+$/.test(retryAfterRaw) ? Number(retryAfterRaw) : undefined
      throw new AccountServiceError(res.status, message, errBody, retryAfterSec)
    }
    return res.json() as Promise<T>
  }
}
