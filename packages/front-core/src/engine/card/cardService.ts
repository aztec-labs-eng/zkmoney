/**
 * The client of the three Card System services: the Card API, the Co-signer and the Vault Manager. Each call carries
 * an account proof that the account's keys sign. The client maps each failure to a `CardServiceError` with a code that
 * a screen can show.
 *
 * Routes and shapes follow the services in the card repository: `card-api/src/api.ts`, `cosigner/src/cosigner.ts` and
 * `vault-manager/src/service.ts`. The proof goes in the `x-account-proof` header (all routes) and in the `proof` field
 * of a POST body.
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

/** What the identity check gives. The Card API's `TestIdentityVerifier` reads these four fields from the proof. */
export interface IdentityProof {
  pass: boolean
  age: number
  nationality: string
  documentCountry: string
}

/** The body of `POST /applications` (`apply` of `card-api/src/api.ts`). */
export interface ApplicationRequest {
  /** The provider's application fields: name, birth date, national id, address and the rest. */
  application: Record<string, unknown>
  identityProof: IdentityProof
  device?: unknown
}

export interface CardView {
  /** The Card API's id. A lock, a replace, the secrets and the registration use it. */
  id: string
  /** The provider's id. The Vault's profile holds this one. Null until the provider issues the card. */
  providerCardId: string | null
  status: "issue_pending" | "active" | "locked" | "cancelled"
  last4: string | null
  vault: string | null
  locked: boolean
  providerFrozen: boolean
  replaced: boolean
}

/** Amounts are strings of whole cents. */
export interface CardOverview {
  account: string
  application: { status: "pending" | "approved" | "rejected" | string } | null
  cards: CardView[]
  vault: {
    address: string
    available: string
    cardCredit: string
    spendPower: string
    depositsFinal: string
    heldForOpenPurchases: string
    caps: { perPurchase: string; perDay: string }
  } | null
  shortfall: { unpaid: string }
  /** Open holds: one row for each approved purchase that has not cleared. */
  holds: HoldRow[]
  transactions: TransactionRow[]
  declines: DeclineRow[]
}

export interface HoldRow {
  provider_txn_id: string
  card_id: string
  authorized: string
  reserved: string
  cleared: string
  authorized_at: string
}

export interface TransactionRow {
  provider_txn_id: string
  card_id: string
  kind: string
  status: string
  authorized_amount: string
  cleared_amount: string
  refunded_amount: string
  authorized_at: string
  merchant: string | null
}

export interface DeclineRow {
  at: string
  amount: string
  reason: string
  /** The reason in plain words, from the Card API. */
  explanation: string
}

/** The provider's AES-GCM ciphertexts, base64 (`getCardSecrets` of `rain/src/client.ts`). */
export interface CardSecrets {
  encryptedPan: { iv: string; data: string }
  encryptedCvc: { iv: string; data: string }
}

/** The Co-signer's answer: hex fields, and the amount in token base units. */
export interface Cosignature {
  nonce: string
  expiry: string
  amountBaseUnits: string
  /** The 4 Schnorr limbs: s.lo, s.hi, e.lo, e.hi. */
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
  apply(request: ApplicationRequest): Promise<{ applicationId: string; status: string }>
  /** The card, active (200) or pending at the provider (202). */
  issueCard(): Promise<{ cardId: string; status: "active" | "issue_pending"; last4: string | null }>
  overview(): Promise<CardOverview>
  lock(cardId: string): Promise<void>
  unlock(cardId: string): Promise<void>
  replace(cardId: string): Promise<{ oldCardId: string; newCardId: string; newCardStatus: string }>
  secrets(cardId: string, sessionId: string): Promise<CardSecrets>
  /** The Card API checks the Vault with the Vault Manager, so the Vault's keys must be stored first. `cardId` is the Card API's id. */
  registerVault(request: { vault: string; cardId: string }): Promise<void>
  storeVaultKeys(request: VaultKeysRequest): Promise<{ verified: boolean }>
  storeOpening(request: {
    vault: string
    profile?: { perTxnCents: string; perDayCents: string; cards: string[]; salt: string }
    exit?: { amountCents: string; nonce: string; salt: string }
  }): Promise<void>
  /** `amount` is whole cents. `to` is the account address that `Vault.withdraw` pays. */
  cosign(request: { vault: string; amount: string; to: string }): Promise<Cosignature>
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
