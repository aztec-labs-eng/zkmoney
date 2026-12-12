/**
 * The client of the three Card System services: the Card API, the Co-signer and the Vault Manager. Each call carries
 * an account proof that the account's keys sign. The client maps each failure to a `CardServiceError` with a code that
 * a screen can show.
 *
 * Routes follow `impl-notes/design.md` §3.4 to §3.6 of the card repository. The Vault Manager's routes are in its
 * `service.ts`. The Card API and the Co-signer had no source when this client was written, so their request shapes are
 * assumptions that `CARD-NOTES.md` lists.
 */
import type { AccountProof } from "./accountProof"

export interface CardEndpoints {
  cardApi: string
  cosigner: string
  vaultManager: string
}

export type CardErrorCode =
  /** The service answered 401: the proof is expired, replayed or wrong. */
  | "proof_refused"
  /** 403 or 404: the caller does not own the card or the Vault. */
  | "not_allowed"
  /** 409: the request conflicts with the service's state, such as a profile that does not open. */
  | "conflict"
  /** 400 or 422: the request is malformed or breaks a rule, such as an amount above the available funds. */
  | "invalid"
  /** 429 or 5xx. */
  | "unavailable"
  /** The request never got an answer. */
  | "network"
  | "unknown"

export class CardServiceError extends Error {
  readonly code: CardErrorCode
  readonly status: number | undefined
  /** The service's own error name, such as `not_controller`. */
  readonly reason: string | undefined
  constructor(
    code: CardErrorCode,
    status: number | undefined,
    reason: string | undefined,
    message: string,
  ) {
    super(message)
    this.name = "CardServiceError"
    this.code = code
    this.status = status
    this.reason = reason
  }
}

export function errorCodeOfStatus(status: number): CardErrorCode {
  if (status === 401) return "proof_refused"
  if (status === 403 || status === 404) return "not_allowed"
  if (status === 409) return "conflict"
  if (status === 400 || status === 422 || status === 402) return "invalid"
  if (status === 429 || status >= 500) return "unavailable"
  return "unknown"
}

type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{
  status: number
  text(): Promise<string>
}>

export interface CardServiceDeps {
  endpoints: CardEndpoints
  fetch: Fetch
  /** A fresh account proof: a new nonce, and an expiry a few minutes ahead. */
  proof(): Promise<AccountProof>
}

/** The header that carries the proof of a call that has no body. */
export const PROOF_HEADER = "x-account-proof"

export interface Application {
  /** The signed application, as the KYC step produced it. */
  signedApplication: string
  /** Test verifier's pass, or a zkPassport proof later. */
  kyc: { verifier: string; proofHash: string; passed: boolean }
}

export interface CardView {
  id: string
  vault?: string
  status: "issue_pending" | "active" | "locked" | "cancelled"
  last4?: string
}

export interface HeldAmount {
  /** Cents. */
  cents: string
  reason: "authorization" | "withdrawal" | "exit" | "forced_charge_reserve" | "debit_due"
  /** What a screen says about the hold: the merchant of an authorization. */
  merchant?: string
}

export interface CardTransaction {
  id: string
  cardId: string
  status: "pending" | "cleared" | "declined" | "reversed" | "refunded"
  /** Cents. */
  amountCents: string
  merchant: string
  /** The decline reason when status is declined, in the services' own words. */
  declineReason?: string
  at: string
}

export interface CardOverview {
  application?: { status: "none" | "pending" | "approved" | "refused" }
  cards: CardView[]
  vault?: {
    address: string
    availableCents: string
    creditCents: string
    holds: HeldAmount[]
    /** The caps and the cards that the Vault's profile commits to. The salt derives from the MSK. */
    profile?: { perTxnCents: string; perDayCents: string; cards: string[] }
  }
  transactions: CardTransaction[]
}

export interface CardSecrets {
  /** The provider's AES-GCM ciphertext of the card number, base64. */
  encryptedPan: { iv: string; data: string }
  encryptedCvc: { iv: string; data: string }
  expMonth: string
  expYear: string
}

export interface Cosignature {
  /** Token base units, as a decimal string. */
  amount: string
  expiry: string
  nonce: string
  /** The 4 Schnorr limbs. */
  signature: string[]
}

export interface VaultKeysRequest {
  vault: string
  /** Hex of the serialized contract instance. */
  instance: string
  controllerSalt: string
  keys: Record<string, string>
  profile: { perTxnCents: string; perDayCents: string; cards: string[]; salt: string }
}

export interface CardService {
  apply(application: Application): Promise<{ status: "pending" | "approved" | "refused" }>
  issueCard(): Promise<CardView>
  overview(): Promise<CardOverview>
  lock(cardId: string): Promise<void>
  unlock(cardId: string): Promise<void>
  replace(cardId: string): Promise<CardView>
  /** The provider's public key that the browser encrypts its session key to. */
  sessionPublicKey(): Promise<string>
  secrets(cardId: string, sessionId: string): Promise<CardSecrets>
  /** Tells the Card API the Vault's address and its card, once the Vault's keys are with the Vault Manager. */
  registerVault(request: { vault: string; cardId?: string }): Promise<void>
  storeVaultKeys(request: VaultKeysRequest): Promise<{ verified: boolean }>
  storeOpening(request: {
    vault: string
    profile?: { perTxnCents: string; perDayCents: string; cards: string[]; salt: string }
    exit?: { amountCents: string; nonce: string; salt: string }
  }): Promise<void>
  cosign(request: { vault: string; amount: string }): Promise<Cosignature>
}

export function createCardService(deps: CardServiceDeps): CardService {
  const call = async <T>(
    base: string,
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
    extraHeaders?: Record<string, string>,
  ): Promise<T> => {
    const proof = await deps.proof()
    const headers: Record<string, string> = { accept: "application/json", ...extraHeaders }
    let payload: string | undefined
    if (method === "POST") {
      headers["content-type"] = "application/json"
      payload = JSON.stringify({ ...body, proof })
    } else {
      headers[PROOF_HEADER] = JSON.stringify(proof)
    }
    let res: Awaited<ReturnType<Fetch>>
    try {
      res = await deps.fetch(`${base.replace(/\/+$/, "")}${path}`, {
        method,
        headers,
        body: payload,
      })
    } catch (cause) {
      throw new CardServiceError(
        "network",
        undefined,
        undefined,
        `The service did not answer ${path}: ${String(cause)}`,
      )
    }
    const text = await res.text()
    let parsed: unknown
    try {
      parsed = text === "" ? {} : JSON.parse(text)
    } catch {
      parsed = undefined
    }
    if (res.status < 200 || res.status >= 300) {
      const reason = (parsed as { error?: unknown } | undefined)?.error
      const message = (parsed as { message?: unknown } | undefined)?.message
      throw new CardServiceError(
        errorCodeOfStatus(res.status),
        res.status,
        typeof reason === "string" ? reason : undefined,
        typeof message === "string" ? message : `${path} answered ${res.status}.`,
      )
    }
    if (parsed === undefined)
      throw new CardServiceError(
        "unknown",
        res.status,
        undefined,
        `${path} answered with text that is no JSON.`,
      )
    return parsed as T
  }
  const { cardApi, cosigner, vaultManager } = deps.endpoints
  const ok = async (p: Promise<unknown>) => void (await p)
  return {
    apply: (application) => call(cardApi, "POST", "/applications", { ...application }),
    issueCard: () => call(cardApi, "POST", "/cards/issue", {}),
    overview: () => call(cardApi, "GET", "/me"),
    lock: (id) => ok(call(cardApi, "POST", `/cards/${encodeURIComponent(id)}/lock`, {})),
    unlock: (id) => ok(call(cardApi, "POST", `/cards/${encodeURIComponent(id)}/unlock`, {})),
    replace: (id) => call(cardApi, "POST", `/cards/${encodeURIComponent(id)}/replace`, {}),
    sessionPublicKey: async () =>
      (await call<{ publicKey: string }>(cardApi, "GET", "/cards/session-public-key")).publicKey,
    // The session id is the browser's session key, encrypted to the provider. The Card API only forwards it.
    secrets: (id, sessionId) =>
      call(cardApi, "GET", `/cards/${encodeURIComponent(id)}/secrets`, undefined, {
        "x-session-id": sessionId,
      }),
    registerVault: (request) => ok(call(cardApi, "POST", "/vaults/register", { ...request })),
    storeVaultKeys: (request) => call(vaultManager, "POST", "/vaults/keys", { ...request }),
    storeOpening: (request) => ok(call(vaultManager, "POST", "/vaults/opening", { ...request })),
    cosign: (request) => call(cosigner, "POST", "/withdrawals/cosign", { ...request }),
  }
}
