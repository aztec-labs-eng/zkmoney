/**
 * The Card API client. Each request carries `X-Card-Auth: <authPubKeyHex>.<unixSeconds>.<sigHex>`.
 * The signature is secp256k1 (low-s, compact `r||s`) by the card auth key over
 * `sha256(method + "\n" + path + "\n" + ts + "\n" + sha256hex(body))`. The path includes the query.
 */
import { diagnosticText, WalletError } from "@obsidion/core/errors"
import { secp256k1 } from "@noble/curves/secp256k1"
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils"

export type CardApiFetch = (url: string, init: RequestInit) => Promise<Response>

/** A refusal by the Card API (`status` 4xx or 5xx), or no answer (`card.unreachable`). */
export function cardFailure(status: number, reason: string, detail: string): WalletError {
  return status === 0
    ? new WalletError("card.unreachable", detail)
    : new WalletError("card.refused", detail, { data: { status: String(status), reason } })
}

/** The HTTP status of a `card.refused` failure; 0 for any other error. */
export const refusedStatus = (err: unknown): number =>
  err instanceof WalletError && err.code === "card.refused" ? Number(err.data?.status ?? 0) : 0

export function signingPayload(method: string, path: string, ts: number, body: string): Uint8Array {
  const bodyHash = bytesToHex(sha256(utf8ToBytes(body)))
  return sha256(utf8ToBytes(`${method.toUpperCase()}\n${path}\n${ts}\n${bodyHash}`))
}

export function authHeader(
  key: { privateKey: string; publicKey: string },
  method: string,
  path: string,
  ts: number,
  body: string,
): string {
  const digest = signingPayload(method, path, ts, body)
  const sig = secp256k1.sign(digest, hexToBytes(key.privateKey), { lowS: true })
  return `${key.publicKey}.${ts}.${bytesToHex(sig.toCompactRawBytes())}`
}

export interface CardApiDeps {
  baseUrl: string
  /** Seconds since the epoch; the page clock. */
  nowSeconds(): number
  fetch: CardApiFetch
  key: { privateKey: string; publicKey: string }
}

export type ApplicationStatus = "none" | "pending" | "approved" | "denied"
export interface ApplicationView {
  status: ApplicationStatus
  reason?: string
  submittedAt?: number
}
export type CardStatus = "issuing" | "active" | "locked" | "cancelled"
export interface CardView {
  id: string
  status: CardStatus
  last4: string
  userLocked: boolean
  registered: boolean
  vault: string
  cardHash: string
  issuedAt: number
}
export interface VaultView {
  vault: string
  /** Amounts are token base units as decimal strings (18 decimals). */
  deposits: string
  finalDeposits: string
  available: string
  cardCredit: string
  shortfall: string
  pending: string
  caps: { perTxn: string; perDay: string }
  /** Plain-word reasons that funds cannot be withdrawn now. */
  withdrawBlockers: string[]
  exitRequestedAt?: number
  /** Exit requests the Vault holds, in order; the index is the `complete_exit` argument. */
  exits?: { index: number; amount: string; payoutAt: number }[]
}
export interface TransactionView {
  id: string
  merchant: string
  mcc?: string
  amount: string
  kind: "purchase" | "refund" | "reversal" | "chargeback"
  status: "pending" | "settled" | "declined"
  declineReason?: string
  at: number
  cardLast4: string
}
export interface WithdrawalView {
  id: string
  requestId: string
  amount: string
  status: "reserved" | "executed" | "failed" | "expired"
}
/** What a Vault is wired to at deploy, and the provider key for the card details session. */
export interface CardApiConfig {
  token: string
  batcher: string
  signerRegistry: string
  /** The provider's public key (PEM) for the encrypted card-details session. */
  providerPublicKey: string
  /** Vault delays in seconds; absent fields keep the Vault defaults. */
  delays?: Partial<{
    requestWindow: number
    userChange: number
    exit: number
    authExpiry: number
    registryMinAge: number
  }>
}
/** Checks a `GET /v1/config` reply: the three contract addresses must be set. */
export function parseCardApiConfig(value: unknown): CardApiConfig {
  const v = (value ?? {}) as Partial<CardApiConfig>
  for (const name of ["token", "batcher", "signerRegistry"] as const) {
    if (typeof v[name] !== "string" || v[name] === "") {
      throw new WalletError("card.notReady", `The Card API config has no ${name}`)
    }
  }
  return v as CardApiConfig
}

export interface RegisterBody {
  vault: string
  vaultSecretKey: string
  accountAddress: string
}
export interface CardSecretsReply {
  /** Provider-encrypted card number, CVV and expiry. The server never sees them in plain text. */
  encryptedPan: string
  encryptedCvc: string
  iv: string
  expiryMonth: string
  expiryYear: string
}

/** The card view as the Card API sends it (Card API spec, "Card view"). */
export interface RawCardView {
  cardId: string
  status: CardStatus
  last4: string
  locked?: boolean
  userLocked: boolean
  providerLocked?: boolean
  cardHash: string
  registered: boolean
}

export const toCardView = (raw: RawCardView): CardView => ({
  id: raw.cardId,
  status: raw.status,
  last4: raw.last4,
  userLocked: raw.userLocked,
  registered: raw.registered,
  vault: "",
  cardHash: raw.cardHash,
  issuedAt: 0,
})

const newClientCardId = (): string =>
  `card-${bytesToHex(crypto.getRandomValues(new Uint8Array(12)))}`

/** A transaction and a decline as the Card API sends them (Card API spec, "GET /v1/transactions"). */
export interface RawTransaction {
  id: string
  merchant: string
  state: "pending" | "settled" | "credit" | "closed"
  pending: string
  charged: string
  credited: string
  unpaid: string
  authTime: number
}
export interface RawDecline {
  id: string
  amount: string
  reason: string
  at: number
}

export const toTransactionView = (t: RawTransaction): TransactionView => ({
  id: t.id,
  merchant: t.merchant,
  amount: t.state === "pending" ? t.pending : t.state === "credit" ? t.credited : t.charged,
  kind: t.state === "credit" ? "refund" : "purchase",
  status: t.state === "pending" ? "pending" : "settled",
  at: t.authTime * 1000,
  cardLast4: "",
})

export const toDeclineView = (d: RawDecline): TransactionView => ({
  id: d.id,
  merchant: "",
  amount: d.amount,
  kind: "purchase",
  status: "declined",
  declineReason: d.reason,
  at: d.at,
  cardLast4: "",
})

export function createCardApi(deps: CardApiDeps) {
  // The API refuses a signature that it already saw, and the signing is deterministic, so two equal requests in one
  // second would collide. Each request takes a later second than the one before (Card API spec, "Auth").
  let lastTs = 0
  async function call<T>(method: "GET" | "POST", path: string, payload?: unknown): Promise<T> {
    const body = payload === undefined ? "" : JSON.stringify(payload)
    const ts = Math.max(deps.nowSeconds(), lastTs + 1)
    lastTs = ts
    const header = authHeader(deps.key, method, path, ts, body)
    let res: Response
    try {
      res = await deps.fetch(deps.baseUrl + path, {
        method,
        headers: {
          "X-Card-Auth": header,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body } : {}),
      })
    } catch (cause) {
      throw cardFailure(0, "network", diagnosticText(cause))
    }
    const text = await res.text()
    let parsed: unknown
    try {
      parsed = text ? JSON.parse(text) : undefined
    } catch {
      throw cardFailure(res.status, "bad_reply", "The Card API sent a reply that is not JSON")
    }
    if (!res.ok) {
      // The Card API answers { error: "<code>", message: "<text>" }.
      const reply = parsed as { error?: string | { code?: string }; message?: string } | undefined
      const code = typeof reply?.error === "string" ? reply.error : reply?.error?.code
      throw cardFailure(res.status, code ?? "refused", reply?.message ?? res.statusText)
    }
    return parsed as T
  }
  return {
    config: async () => parseCardApiConfig(await call<unknown>("GET", "/v1/config")),
    register: (body: RegisterBody) => call<{ ok: true }>("POST", "/v1/register", body),
    applications: {
      submit: (body: {
        signedApplication: string
        applicationHash: string
        passportProof: string
      }) => call<ApplicationView>("POST", "/v1/applications", body),
      me: () => call<ApplicationView>("GET", "/v1/applications/me"),
    },
    cards: {
      // A client card id makes a retry find the same card (Card API spec, "POST /v1/cards").
      issue: async (cardId: string = newClientCardId()) =>
        toCardView(await call<RawCardView>("POST", "/v1/cards", { cardId })),
      list: async () => ({
        cards: (await call<{ cards: RawCardView[] }>("GET", "/v1/cards")).cards.map(toCardView),
      }),
      lock: async (id: string) =>
        toCardView(await call<RawCardView>("POST", `/v1/cards/${encodeURIComponent(id)}/lock`)),
      unlock: async (id: string) =>
        toCardView(await call<RawCardView>("POST", `/v1/cards/${encodeURIComponent(id)}/unlock`)),
      replace: async (id: string, newCardId: string = newClientCardId()) =>
        toCardView(
          await call<RawCardView>("POST", `/v1/cards/${encodeURIComponent(id)}/replace`, {
            cardId: newCardId,
          }),
        ),
      secrets: (id: string, sessionId: string) =>
        call<CardSecretsReply>("POST", `/v1/cards/${encodeURIComponent(id)}/secrets`, {
          sessionId,
        }),
    },
    vault: () => call<VaultView>("GET", "/v1/vault"),
    transactions: async () => {
      const raw = await call<{ transactions: RawTransaction[]; declined?: RawDecline[] }>(
        "GET",
        "/v1/transactions",
      )
      return {
        transactions: [
          ...raw.transactions.map(toTransactionView),
          ...(raw.declined ?? []).map(toDeclineView),
        ],
      }
    },
    withdrawals: {
      create: (body: { requestId: string; amount: string }) =>
        call<WithdrawalView>("POST", "/v1/withdrawals", body),
      list: () => call<{ withdrawals: WithdrawalView[] }>("GET", "/v1/withdrawals"),
    },
  }
}
export type CardApi = ReturnType<typeof createCardApi>
