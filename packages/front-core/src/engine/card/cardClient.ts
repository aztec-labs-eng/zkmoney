/**
 * The HTTP client of the Card System's four services: the Vault Manager, the Card API, the
 * Co-signer and the View. Each request carries `x-card-auth`, a signature by the Vault's card auth
 * key, which the Card System takes as proof that the caller controls the account.
 */
import { WalletError } from "../errors"
import type { CoSignedWithdrawal, SerializedVaultKeys } from "@obsidion/sdk"

/** One base URL for each service. They may share a host and differ in path prefix. */
export interface CardEndpoints {
  vaultManager: string
  cardApi: string
  cosigner: string
  view: string
}

export type ApplicationStatus = "none" | "pending" | "approved" | "declined" | "finalized"

export interface CardRow {
  card_id: string
  status: string
  user_locked: boolean
  provider_locked: boolean
  provider_blocked: boolean
  system_locked: boolean
  registered_at: string | null
  replaced_at: string | null
  issued_at: string
}

/** Amounts are decimal strings of token base units, as the services send them. */
export interface VaultFigures {
  credit: string
  principal: string
  owed: string
  openBacking: string
  pendingWithdrawals: string
  exitReserve: string
  forcedReserve: string
  unpaidShortfall: string
  spendable: string
  available: string
}

export interface VaultSummary {
  vault: string
  figures: VaultFigures
  /** Each amount held back from what can be withdrawn, with its reason. */
  held: { reason: string; amount: string }[]
  caps: { txn: string; day: string }
  pendingCaps: { caps_txn: string; caps_day: string; applies_at: number }[]
  owner: string | null
  pendingOwner: string | null
  ownerAt: number | null
  snapshotBlock: number | null
}

export interface CardTransaction {
  provider_txn_id: string
  card_id: string
  auth_time: string
  mcc: string | null
  amount: string
  cleared: string | null
  status: string
  reason: string | null
}

export interface CardDecline {
  provider_txn_id: string
  card_id: string
  amount: string
  reason: string
  created_at: string
}

export interface CardHistory {
  transactions: CardTransaction[]
  declines: CardDecline[]
}

export interface EncryptedDetailsReply {
  encrypted: string
  iv: string
}

export interface CardClient {
  registerVault(vault: string, keys: SerializedVaultKeys): Promise<void>
  apply(input: {
    kyc: unknown
    personHash: string
    disclosuresAcceptedAt: string
  }): Promise<{ status: ApplicationStatus }>
  application(): Promise<{ status: ApplicationStatus }>
  issueCard(): Promise<{ cardId: string }>
  cards(): Promise<CardRow[]>
  registerCard(cardId: string, cardHash: string): Promise<{ status: string }>
  lock(cardId: string): Promise<void>
  unlock(cardId: string): Promise<void>
  replace(cardId: string): Promise<{ cardId: string }>
  details(cardId: string, sessionKey: string): Promise<EncryptedDetailsReply>
  cosign(amount: bigint): Promise<CoSignedWithdrawal>
  vault(): Promise<VaultSummary>
  history(): Promise<CardHistory>
}

export interface CardClientDeps {
  endpoints: CardEndpoints
  /** The `fetch` of the host. */
  fetch: typeof fetch
  /** Signs a request: the sdk's `signCardRequest` over the account's auth key. */
  sign(method: string, path: string, body: string, ts: number): string
  /** Unix seconds. */
  nowSeconds(): number
}

const trimSlash = (url: string) => url.replace(/\/+$/, "")

export function createCardClient(deps: CardClientDeps): CardClient {
  const { endpoints } = deps

  /**
   * One signed request. `path` is the service's route, with no query and no base path: the service
   * verifies the signature over the route it matched.
   */
  async function call<T>(
    base: string,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    query = "",
  ): Promise<T> {
    const text =
      body === undefined
        ? ""
        : JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v))
    let res: Response
    try {
      res = await deps.fetch(`${trimSlash(base)}${path}${query}`, {
        method,
        headers: {
          "content-type": "application/json",
          "x-card-auth": deps.sign(method, path, text, deps.nowSeconds()),
        },
        body: method === "GET" ? undefined : text,
      })
    } catch (cause) {
      throw new WalletError("card.unreachable", `${method} ${path}`, { cause })
    }
    const reply = (await res.json().catch(() => ({}))) as { error?: string } & Record<
      string,
      unknown
    >
    if (res.ok) return reply as T
    const detail = `${method} ${path}: ${res.status} ${reply.error ?? ""}`.trim()
    if (res.status === 401) throw new WalletError("card.unauthorized", detail)
    if (res.status === 451) throw new WalletError("card.region", detail)
    if (res.status === 503) throw new WalletError("card.unreachable", detail)
    throw new WalletError("card.refused", detail, { data: { status: String(res.status) } })
  }

  const api = (method: "GET" | "POST", path: string, body?: unknown, query?: string) =>
    call<never>(endpoints.cardApi, method, path, body, query)

  return {
    async registerVault(vault, keys) {
      await call(endpoints.vaultManager, "POST", "/vaults", { vault, keys })
    },
    apply: (input) => api("POST", "/applications", input),
    application: () => api("GET", "/applications"),
    issueCard: () => api("POST", "/cards"),
    async cards() {
      return ((await api("GET", "/cards")) as { cards: CardRow[] }).cards
    },
    registerCard: (cardId, cardHash) =>
      api("POST", `/cards/${encodeURIComponent(cardId)}/register`, { cardHash }),
    async lock(cardId) {
      await api("POST", `/cards/${encodeURIComponent(cardId)}/lock`)
    },
    async unlock(cardId) {
      await api("POST", `/cards/${encodeURIComponent(cardId)}/unlock`)
    },
    replace: (cardId) => api("POST", `/cards/${encodeURIComponent(cardId)}/replace`),
    details: (cardId, sessionKey) =>
      api(
        "GET",
        `/cards/${encodeURIComponent(cardId)}/details`,
        undefined,
        `?sessionKey=${encodeURIComponent(sessionKey)}`,
      ),
    async cosign(amount) {
      const r = await call<{ amount: string; nonce: string; expiry: string; signature: string }>(
        endpoints.cosigner,
        "POST",
        "/withdrawals",
        { amount: amount.toString() },
      )
      return { amount: BigInt(r.amount), nonce: r.nonce, expiry: r.expiry, signature: r.signature }
    },
    vault: () => call(endpoints.view, "GET", "/vault"),
    history: () => call(endpoints.view, "GET", "/transactions"),
  }
}
