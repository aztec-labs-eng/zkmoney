/**
 * The client of the Card System's two HTTP services: the Card API (session, application, cards,
 * locks, registration, details) and the Vault API (the Vault's figures, the co-signed withdrawal,
 * the history). A session is a challenge that the account's Card System key signs: the key is the
 * MSK-derived session key, which stays the same across passkey changes. The client holds the
 * session token in memory and opens a new session when the services answer 401.
 */
import { WalletError } from "../engine/errors"
import { within } from "../engine/runtime/runtime"

/** The Card System session key: its public key, and a signature over a challenge nonce. */
export interface CardSessionSigner {
  publicKey: { x: string; y: string }
  /** The Schnorr signature over the session message of `nonce`, as two 32-byte hex values. */
  signChallenge(nonce: string): Promise<{ s: string; e: string }>
}

export interface CardClientConfig {
  cardApiUrl: string
  vaultApiUrl: string
  signer: CardSessionSigner
  /** The bound of one request, in milliseconds. Default 20 000. */
  timeoutMs?: number
  /** Headers every request carries, such as the geo headers a local stack has no edge to set. */
  headers?: Record<string, string>
  /** The fetch to use; the page's by default. */
  fetch?: typeof fetch
}

export type ApplicationStatus = "approved" | "denied" | "pending" | "creating"

export interface CardRow {
  card_id: string
  status: string
  provider_target: string
  provider_applied: string
  issued_at: string
  /** The registration of the card on its Vault, if it has one. */
  registration: string | null
  vault: string | null
  locked: boolean
}

export interface RegistrationBody {
  /** The Vault address, as `0x` hex. */
  vault: string
  /** The Vault's controller: the account's address. */
  controller: string
  /** The Vault's salt, as a decimal string: the card commitments use it. */
  salt: string
  keysCiphertext: string
}

export interface VaultFigures {
  vault: string
  /** Each amount is a decimal string of token base units. */
  depositedUnits: string
  cardCreditUnits: string
  availableToWithdrawUnits: string
  availableToSpendUnits: string
  pendingPurchases: {
    provider_tx_id: string
    status: string
    backing_units: string
    held_units: string
    auth_time_ms: string | number
  }[]
  heldReasons: { reason: string; amount: string }[]
  depositsBecomeAvailable: { amount: string; finalAt: number }[]
  updatedAt: string
}

export interface CosignBody {
  vault: string
  amountUnits: string
  /** Unix seconds. */
  expiry: number
  nonce: string
  signature: { s: string; e: string }
  signerPublicKey: { x: string; y: string }
}

export interface HistoryBody {
  approvals: {
    provider_tx_id: string
    card_id: string
    status: string
    reason: string | null
    authorized_units: string
    held_units: string
    auth_time_ms: string | number
    created_at: string
  }[]
  vaultTxs: {
    tx_id: string
    op: string
    status: string
    tx_hash: string | null
    created_at: string
  }[]
  shortfalls: {
    tx_id: string
    amount_units: string
    reason: string
    created_at: string
    repaid_at: string | null
  }[]
}

/** A service refusal: its HTTP `status`, the body's `error`, and what the body adds. */
export interface CardRefusal {
  status: number
  error: string
  /** Set on a refused co-signature that names how much the Vault could release. */
  availableUnits?: string
  /** True when the service says a later try may pass, such as a provider outage. */
  retry: boolean
}

/** The refusal a `cardService.refused` error carries; undefined for any other error. */
export function cardRefusal(err: unknown): CardRefusal | undefined {
  if (!(err instanceof WalletError) || err.code !== "cardService.refused") return undefined
  const data = err.data ?? {}
  return {
    status: Number(data.status),
    error: data.error ?? "",
    availableUnits: data.availableUnits,
    retry: data.retry === "true",
  }
}

const DEFAULT_TIMEOUT_MS = 20_000

export class CardClient {
  private token: Promise<string> | undefined
  private readonly doFetch: typeof fetch
  private readonly timeoutMs: number

  constructor(private readonly settings: CardClientConfig) {
    this.doFetch = settings.fetch ?? ((...args) => fetch(...args))
    this.timeoutMs = settings.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  // ------------------------------------------------------------------ session

  /** The session token: one challenge, signed by the session key, shared by concurrent calls. */
  private session(): Promise<string> {
    if (!this.token) {
      const opened = this.openSession()
      opened.catch(() => {
        if (this.token === opened) this.token = undefined
      })
      this.token = opened
    }
    return this.token
  }

  private async openSession(): Promise<string> {
    const { publicKey, signChallenge } = this.settings.signer
    const { nonce } = await this.call<{ nonce: string }>(
      this.settings.cardApiUrl,
      "POST",
      "/session/challenge",
      { publicKey },
    )
    const signature = await signChallenge(nonce)
    const opened = await this.call<{ token: string }>(
      this.settings.cardApiUrl,
      "POST",
      "/session",
      {
        publicKey,
        nonce,
        signature,
      },
    )
    if (typeof opened.token !== "string") {
      throw new WalletError("cardService.malformed", "POST /session")
    }
    return opened.token
  }

  /** A call with the session token. A 401 means the session ended: it opens a new one once. */
  private async authed<T>(
    base: string,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const run = async () =>
      this.call<T>(base, method, path, body, {
        ...headers,
        Authorization: `Bearer ${await this.session()}`,
      })
    try {
      return await run()
    } catch (err) {
      if (cardRefusal(err)?.status !== 401) throw err
      this.token = undefined
      return run()
    }
  }

  // ------------------------------------------------------------------ Card API

  /** The Card API's public settings: the Vault Manager's X25519 key (32 bytes, hex). No session. */
  config(): Promise<{ vaultManagerPublicKey: string }> {
    return this.call(this.settings.cardApiUrl, "GET", "/config")
  }

  /** Applies for a card with the KYC data. One application per account: a repeat reads the same one. */
  apply(kyc: Record<string, unknown>): Promise<{ status: ApplicationStatus }> {
    return this.authed(this.settings.cardApiUrl, "POST", "/apply", { kyc })
  }

  /** The application's status. A 404 `no_application` refusal means none was made. */
  application(): Promise<{ status: ApplicationStatus }> {
    return this.authed(this.settings.cardApiUrl, "GET", "/application")
  }

  /** Issues a card. The same `requestId` finds the same card, so a retry never makes two. */
  issueCard(requestId: string, replaces?: string): Promise<{ cardId: string }> {
    return this.authed(this.settings.cardApiUrl, "POST", "/cards/issue", { requestId, replaces })
  }

  cards(): Promise<CardRow[]> {
    return this.authed(this.settings.cardApiUrl, "GET", "/cards")
  }

  lock(cardId: string): Promise<{ locked: true; providerApplied: boolean }> {
    return this.authed(
      this.settings.cardApiUrl,
      "POST",
      `/cards/${encodeURIComponent(cardId)}/lock`,
    )
  }

  unlock(cardId: string): Promise<{ locked: false; providerApplied: boolean }> {
    return this.authed(
      this.settings.cardApiUrl,
      "POST",
      `/cards/${encodeURIComponent(cardId)}/unlock`,
    )
  }

  cancel(cardId: string): Promise<{ cancelled: true; providerApplied: boolean }> {
    return this.authed(
      this.settings.cardApiUrl,
      "POST",
      `/cards/${encodeURIComponent(cardId)}/cancel`,
    )
  }

  /**
   * The card's details, encrypted by the provider to `sessionId`: a session key that the app made
   * for this read. The Card System never sees them in plain text.
   */
  details(cardId: string, sessionId: string): Promise<unknown> {
    return this.authed(
      this.settings.cardApiUrl,
      "GET",
      `/cards/${encodeURIComponent(cardId)}/details`,
      undefined,
      { SessionId: sessionId },
    )
  }

  /** Registers the card on its Vault. A card keeps its first Vault for ever. */
  register(cardId: string, body: RegistrationBody): Promise<{ status: string }> {
    return this.authed(
      this.settings.cardApiUrl,
      "POST",
      `/cards/${encodeURIComponent(cardId)}/register`,
      body,
    )
  }

  registration(cardId: string): Promise<{ status: string; vault?: string }> {
    return this.authed(
      this.settings.cardApiUrl,
      "GET",
      `/cards/${encodeURIComponent(cardId)}/registration`,
    )
  }

  // ------------------------------------------------------------------ Vault API

  /** The addresses of the Vaults the account registered with the Card System. */
  vaults(): Promise<string[]> {
    return this.authed(this.settings.vaultApiUrl, "GET", "/vaults")
  }

  vault(vault: string): Promise<VaultFigures> {
    return this.authed(
      this.settings.vaultApiUrl,
      "GET",
      `/vault?vault=${encodeURIComponent(vault)}`,
    )
  }

  /**
   * The Authorizer's co-signature for a fast withdrawal of `amountUnits`. A 409 refusal names why,
   * and says in `availableUnits` how much the Vault could release.
   */
  withdraw(vault: string, amountUnits: bigint): Promise<CosignBody> {
    return this.authed(this.settings.vaultApiUrl, "POST", "/withdraw", {
      vault,
      amountUnits: amountUnits.toString(),
    })
  }

  history(vault: string): Promise<HistoryBody> {
    return this.authed(
      this.settings.vaultApiUrl,
      "GET",
      `/history?vault=${encodeURIComponent(vault)}`,
    )
  }

  // ------------------------------------------------------------------ transport

  /**
   * One request and its reply, bounded by the timeout; past it the request aborts and the call
   * throws a `timeout` code. A failed request is never sent again here: whoever owns the read
   * retries it.
   */
  private async call<T>(
    base: string,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const controller = new AbortController()
    const answered = this.doFetch(`${base}${path}`, {
      method,
      headers: {
        ...this.settings.headers,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    }).then((res) => this.parse<T>(res, `${method} ${path}`))
    return within(answered, `card-service ${path}`, { ms: this.timeoutMs }).finally(() =>
      controller.abort(),
    )
  }

  /** A refusal throws `cardService.refused`; see {@link cardRefusal} for its `data`. */
  private async parse<T>(res: Response, route: string): Promise<T> {
    const text = await res.text()
    let parsed: unknown
    try {
      parsed = text === "" ? undefined : JSON.parse(text)
    } catch {
      throw new WalletError("cardService.malformed", route)
    }
    if (!res.ok) {
      const body =
        typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {}
      const data: Record<string, string> = { status: String(res.status) }
      data.error = typeof body.error === "string" ? body.error : res.statusText
      if (typeof body.availableUnits === "string") data.availableUnits = body.availableUnits
      if (typeof body.retry === "boolean") data.retry = String(body.retry)
      throw new WalletError("cardService.refused", data.error, { data })
    }
    if (parsed === undefined) throw new WalletError("cardService.malformed", route)
    return parsed as T
  }
}
