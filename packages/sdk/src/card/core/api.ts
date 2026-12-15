// The Card System HTTP client: the user API, the co-signer, and the fake provider's control routes for the test
// panel. Each wallet request carries the `X-Card-Auth` header.
import { cardAuthHeader, type CardAuthKey } from "./auth.js"
import {
  CardApiError,
  type CardOverview,
  type CardProgramConfig,
  type WithdrawalGrant,
} from "./types.js"

export type CardServiceUrls = {
  /** The user API (`user_api.ts`). It serves `/v1/config`, so the wallet learns the co-signer URL from it. */
  card: string
  /** The fake provider's control routes. Only the test panel uses them. */
  sim?: string
}

export type CardApiDeps = {
  urls: CardServiceUrls
  /** The account's card auth key. Called for each request. */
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
    sim: deps.urls.sim === undefined ? undefined : trimSlash(deps.urls.sim),
  }
  let cosigner: string | undefined

  async function call<T>(
    base: string,
    method: "GET" | "POST",
    path: string,
    body: unknown,
    signed: boolean,
    extra: Record<string, string> = {},
  ): Promise<T> {
    const text = body === undefined ? "" : JSON.stringify(body)
    const headers: Record<string, string> = { ...extra }
    if (text) headers["content-type"] = "application/json"
    if (signed) {
      headers["x-card-auth"] = await cardAuthHeader(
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

  const get = <T>(path: string) => call<T>(urls.card, "GET", path, undefined, true)
  const post = <T>(path: string, body: unknown = {}) => call<T>(urls.card, "POST", path, body, true)

  function simPost<T>(path: string, body: unknown): Promise<T> {
    if (!urls.sim) throw new Error("The provider simulator URL is not set.")
    // The simulator's control routes need its token. The user pastes it in the test panel; it stays in this browser.
    const token = simToken()
    return call<T>(urls.sim, "POST", path, body, false, token ? { "x-sim-token": token } : {})
  }

  return {
    /** The deployment of the Card System. It needs no auth. */
    config: async (): Promise<CardProgramConfig> => {
      const config = await call<CardProgramConfig>(urls.card, "GET", "/v1/config", undefined, false)
      cosigner = trimSlash(config.cosigner)
      return config
    },
    /** The first request binds the card auth key to the account. A repeat returns the same user. */
    session: (account: string) => post<{ userId: string | number }>("/v1/session", { account }),
    overview: () => get<CardOverview>("/v1/overview"),
    /** `acceptedTerms` is `"yes"`. `kycRef` is the KYC proof. */
    apply: (kycRef: string) =>
      post<{ status: string }>("/v1/apply", { kycRef, acceptedTerms: "yes" }),
    issueCard: () => post<{ cardId: string }>("/v1/cards/issue"),
    /** The Card System has one live card for each account, so no route takes a card ID. */
    lock: () => post<{ locked: true }>("/v1/cards/lock"),
    unlock: () => post<{ locked: false }>("/v1/cards/unlock"),
    replace: () => post<{ cardId: string }>("/v1/cards/replace"),
    /** `keys` is the JSON of `encodeRegistration`. */
    registerVault: (registration: {
      vault: string
      pocket: string
      keys: string
      cardId: string
    }) => post<{ status: "pending" | "registered" }>("/v1/vaults/register", registration),
    /** `amount` is USD cents. The co-signer answers a grant that the Vault checks. */
    cosign: (amount: string, to: string) => {
      if (!cosigner) throw new Error("Read the config before a withdrawal.")
      return call<WithdrawalGrant>(
        cosigner,
        "POST",
        "/v1/withdrawals/cosign",
        { amount, to },
        true,
      )
    },
    /** The fake provider's control routes. They change only provider state. */
    sim: {
      authorize: (body: { cardId: string; amount: string; mcc?: string; merchant?: string }) =>
        simPost<{ txnId?: string; decision: "approved" | "declined"; code?: string }>(
          "/sandbox/authorize",
          body,
        ),
      settle: (body: { txnId: string; amount?: string }) =>
        simPost<unknown>("/sandbox/settle", body),
      refund: (body: { cardId: string; amount: string }) =>
        simPost<unknown>("/sandbox/refund", body),
      cardStatus: (body: { cardId: string; status: "locked" | "active" | "canceled" }) =>
        simPost<unknown>("/sandbox/card-status", body),
    },
  }
}

export type CardApi = ReturnType<typeof createCardApi>

const SIM_TOKEN_KEY = "zkmoney.card.simToken"

/** The provider simulator's token, from this browser's storage. A build never contains it. */
export function simToken(): string | undefined {
  try {
    return globalThis.localStorage?.getItem(SIM_TOKEN_KEY) ?? undefined
  } catch {
    return undefined
  }
}

/** Saves or clears the provider simulator's token in this browser. */
export function setSimToken(token: string): void {
  try {
    if (token) globalThis.localStorage?.setItem(SIM_TOKEN_KEY, token)
    else globalThis.localStorage?.removeItem(SIM_TOKEN_KEY)
  } catch {
    // No storage: the panel cannot call the simulator.
  }
}
