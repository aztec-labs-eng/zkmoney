/**
 * The HTTP client of the Card System's wallet API (`card-api`). Every request but the Vault's
 * registration carries the headers `x-vault`, `x-time` (unix seconds) and `x-signature`, a Schnorr
 * signature of the request by the Vault's API key. The key is a Vault constructor value, so the
 * Card System authenticates a request without reading the chain.
 */

/** Signs `(method, path, body, time)` with the Vault's API key and gives the `x-signature` value. */
export type RequestSigner = (
  method: string,
  path: string,
  body: string,
  time: string,
) => Promise<string>

/** The Card System refused or failed a request. `error` is its reason code. */
export class CardApiError extends Error {
  constructor(readonly status: number, readonly error: string, readonly body?: unknown) {
    super(`card api ${status}: ${error}`)
    this.name = "CardApiError"
  }
}

export interface CardApiDeps {
  baseUrl: string
  /** The Vault address, as the `x-vault` header names it. */
  vault: string
  sign: RequestSigner
  fetch?: typeof fetch
  /** Unix seconds, from the page clock. */
  now: () => number
}

/** The row of a card in `GET /v1/me`. */
export interface CardRow {
  card_id: string
  status: string
  last4: string | null
  user_locked: boolean
  provider_locked: boolean
  system_locked: boolean
  issued_at: string | null
  cancelled_at: string | null
}

/** The Card System's view of the Vault, in cents. `bigint` values arrive as decimal strings. */
export interface VaultViewWire {
  vault: string
  tokens: string
  credit: string
  backing: string
  reserve: string
  spendable: string
  withdrawable: string
  shortfall: string
}

export interface MeResponse {
  application: { status: string; reason?: string | null } | null
  cards: CardRow[]
  vault: Record<string, unknown> | undefined
  view: VaultViewWire
}

export interface TransactionRow {
  txn_id: string
  card_id: string
  kind: string
  status: string
  authorized: string | null
  cleared: string | null
  credited: string | null
  auth_time: string
  merchant: string | null
  mcc: string | null
}

export interface DeclineRow {
  txn_id: string
  cents: string
  /** The reason code of the decline, such as `insufficient_funds` or `card_locked`. */
  reason: string
  decided_at: string
}

export interface TransactionsResponse {
  transactions: TransactionRow[]
  declines: DeclineRow[]
}

/** One chunk of a co-signed withdrawal, as `POST /v1/withdrawals` gives it. Bigints are strings. */
export interface WithdrawalChunkWire {
  amountCents: string
  amountUnits: string
  nonce: string
  expiry: string
  signature: string[]
}

export type WithdrawalResponse =
  | { ok: true; chunks: WithdrawalChunkWire[] }
  | {
      ok: false
      reason: "above_withdrawable" | "unknown_vault" | "exit_pending"
      withdrawableCents?: string
    }

export interface ApplyBody {
  /** ISO time at which the user accepted the terms. */
  termsAcceptedAt: string
  /** An identity proof that the Card System verifies and binds to the application. */
  identityProof: unknown
}

export interface CardApi {
  register(body: unknown): Promise<{ vault: string; status: string }>
  apply(body: ApplyBody): Promise<{ status: string }>
  me(): Promise<MeResponse>
  transactions(): Promise<TransactionsResponse>
  attach(body: { cardId: string; salt: string }): Promise<{ cardId: string; status: string }>
  lock(): Promise<{ cardId: string; locked: boolean }>
  unlock(): Promise<{ cardId: string; locked: boolean }>
  replace(): Promise<{ cancelled: string }>
  dispute(txnId: string): Promise<{ cardId: string; locked: boolean }>
  withdrawal(amountCents: bigint): Promise<WithdrawalResponse>
  secrets(sessionId: string): Promise<unknown>
}

export function createCardApi(deps: CardApiDeps): CardApi {
  const doFetch = deps.fetch ?? ((...a) => globalThis.fetch(...a))
  const { now } = deps
  const base = deps.baseUrl.replace(/\/+$/, "")

  async function call<T>(method: "GET" | "POST", path: string, payload?: unknown): Promise<T> {
    const body = payload === undefined ? "" : JSON.stringify(payload)
    const time = String(now())
    const headers: Record<string, string> = {
      "x-vault": deps.vault,
      "x-time": time,
      "x-signature": await deps.sign(method, path, body, time),
    }
    if (body) headers["content-type"] = "application/json"
    const res = await doFetch(`${base}${path}`, { method, headers, ...(body ? { body } : {}) })
    const text = await res.text()
    const json: unknown = text ? JSON.parse(text) : {}
    // The withdrawal route answers 409 with a reason the screen shows; every other 4xx is an error.
    if (!res.ok && !(path === "/v1/withdrawals" && res.status === 409)) {
      const error = (json as { error?: unknown }).error
      throw new CardApiError(res.status, typeof error === "string" ? error : "unknown", json)
    }
    return json as T
  }

  return {
    register: (body) => call("POST", "/v1/vaults", body),
    apply: (body) => call("POST", "/v1/applications", body),
    me: () => call("GET", "/v1/me"),
    transactions: () => call("GET", "/v1/transactions"),
    attach: (body) => call("POST", "/v1/cards/attach", body),
    lock: () => call("POST", "/v1/card/lock", {}),
    unlock: () => call("POST", "/v1/card/unlock", {}),
    replace: () => call("POST", "/v1/card/replace", {}),
    dispute: (txnId) => call("POST", "/v1/card/dispute", { txnId }),
    withdrawal: (amountCents) =>
      call("POST", "/v1/withdrawals", { amountCents: amountCents.toString() }),
    secrets: (sessionId) => call("POST", "/v1/card/secrets", { sessionId }),
  }
}
