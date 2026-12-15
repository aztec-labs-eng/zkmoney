// The Card System HTTP client: Card API, Ledger API, the Settler's registration route, and the provider
// simulator routes of the test panel. Each wallet request carries the CardAuth header.
import { cardAuthHeader, type CardAuthKey } from "./auth.js"
import {
  CardApiError,
  type ApplicationAnswer,
  type ApplicationRequest,
  type CardProgramConfig,
  type CardRecord,
  type CardSecretsAnswer,
  type CardTransaction,
  type LedgerSummary,
  type VaultRegistration,
  type WithdrawalGrant,
} from "./types.js"

export type CardServiceUrls = {
  /** Card API, local port 23101. */
  card: string
  /** Ledger API, local port 23102. */
  ledger: string
  /** Settler, local port 23103. */
  settler: string
  /** Provider simulator, local port 23110. Only the test panel uses it. */
  sim?: string
}

export type CardApiDeps = {
  urls: CardServiceUrls
  /** The account's card auth key. Called for each request, so a rotation takes effect at once. */
  auth(): Promise<CardAuthKey>
  fetch?: typeof fetch
  /** Unix seconds. */
  now?: () => number
}

const trimSlash = (url: string) => url.replace(/\/+$/, "")

export function createCardApi(deps: CardApiDeps) {
  const doFetch = deps.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args))
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000))
  const urls = {
    card: trimSlash(deps.urls.card),
    ledger: trimSlash(deps.urls.ledger),
    settler: trimSlash(deps.urls.settler),
    sim: deps.urls.sim === undefined ? undefined : trimSlash(deps.urls.sim),
  }

  async function call<T>(
    base: string,
    method: "GET" | "POST",
    path: string,
    body: unknown,
    signed: boolean,
  ): Promise<T> {
    const text = body === undefined ? "" : JSON.stringify(body)
    const headers: Record<string, string> = {}
    if (text) headers["content-type"] = "application/json"
    if (signed) {
      headers.authorization = await cardAuthHeader(
        await deps.auth(),
        { method, path, body: text },
        now(),
      )
    }
    const response = await doFetch(`${base}${path}`, {
      method,
      headers,
      ...(text ? { body: text } : {}),
    })
    const raw = await response.text()
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    if (!response.ok) {
      throw new CardApiError(
        response.status,
        typeof parsed.error === "string" ? parsed.error : "unknown",
        parsed,
      )
    }
    return parsed as T
  }

  const get = <T>(base: string, path: string) => call<T>(base, "GET", path, undefined, true)
  const post = <T>(base: string, path: string, body: unknown = {}) =>
    call<T>(base, "POST", path, body, true)

  function simPost<T>(path: string, body: unknown): Promise<T> {
    if (!urls.sim) throw new Error("The provider simulator URL is not set.")
    return call<T>(urls.sim, "POST", path, body, false)
  }

  return {
    /** The Ledger API's program config. It needs no auth. */
    config: () => call<CardProgramConfig>(urls.ledger, "GET", "/v1/config", undefined, false),
    eligibility: (country: string) =>
      get<{ eligible: boolean }>(
        urls.card,
        `/v1/eligibility?country=${encodeURIComponent(country)}`,
      ),
    apply: (request: ApplicationRequest) =>
      post<ApplicationAnswer>(urls.card, "/v1/applications", request),
    /** `undefined` when the account has not applied. */
    application: async (): Promise<ApplicationAnswer | undefined> => {
      try {
        return await get<ApplicationAnswer>(urls.card, "/v1/applications/me")
      } catch (error) {
        if (error instanceof CardApiError && error.status === 404) return undefined
        throw error
      }
    },
    issueCard: () =>
      post<{ cardId: string; status: string; last4: string }>(urls.card, "/v1/cards"),
    cards: async () => (await get<{ cards: CardRecord[] }>(urls.card, "/v1/cards")).cards,
    lock: (cardId: string) =>
      post<{ userLocked: true }>(urls.card, `/v1/cards/${encodeURIComponent(cardId)}/lock`, {
        reason: "user",
      }),
    unlock: (cardId: string) =>
      post<{ userLocked: false }>(urls.card, `/v1/cards/${encodeURIComponent(cardId)}/unlock`),
    replace: (cardId: string) =>
      post<{ cardId: string; last4: string }>(
        urls.card,
        `/v1/cards/${encodeURIComponent(cardId)}/replace`,
      ),
    secrets: (cardId: string, sessionKey: string) =>
      post<CardSecretsAnswer>(urls.card, `/v1/cards/${encodeURIComponent(cardId)}/secrets`, {
        sessionKey,
      }),
    registerVault: (registration: VaultRegistration) =>
      post<{ vault: string; registered: true }>(urls.settler, "/v1/vaults", registration),
    summary: (vault: string) =>
      get<LedgerSummary>(urls.ledger, `/v1/vaults/${encodeURIComponent(vault)}/summary`),
    transactions: async (cardId: string) =>
      (
        await get<{ transactions: CardTransaction[] }>(
          urls.ledger,
          `/v1/cards/${encodeURIComponent(cardId)}/transactions`,
        )
      ).transactions,
    /** `amount` is USD cents. */
    withdrawal: (vault: string, amount: string, to: string) =>
      post<WithdrawalGrant>(urls.ledger, `/v1/vaults/${encodeURIComponent(vault)}/withdrawals`, {
        amount,
        to,
      }),
    /** The test panel's routes. They change only provider state. */
    sim: {
      authorize: (body: { cardId: string; amount: string; mcc?: string; merchant?: string }) =>
        simPost<{ txnId: string; approved: boolean; reason?: string }>("/sim/authorize", body),
      settle: (body: { txnId: string; amount?: string }) => simPost<unknown>("/sim/settle", body),
      refund: (body: { cardId: string; txnId?: string; amount: string }) =>
        simPost<unknown>("/sim/refund", body),
      cardStatus: (body: { cardId: string; status: "locked" | "active" | "canceled" }) =>
        simPost<unknown>("/sim/card-status", body),
    },
  }
}

export type CardApi = ReturnType<typeof createCardApi>
