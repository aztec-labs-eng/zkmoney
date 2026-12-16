/**
 * The client of the Card System's HTTP API. Each call but the bind pair carries `x-card-auth`, signed
 * with the card auth key (`cardAuth.ts`). The client holds no storage: the key lives in memory for the
 * session, and the wallet derives it again from the account secret.
 */
import { WalletError } from "../engine/errors"
import { within } from "../engine/runtime/runtime"
import { CARD_AUTH_HEADER, signCardRequest, type CardAuthKey } from "./cardAuth"
import type {
  Application,
  ApplicationResult,
  BindChallenge,
  BindRequest,
  CardAddPermit,
  CardSummary,
  CardTransaction,
  Decision,
  IssuedCard,
  RegisterVaultRequest,
  RegisterVaultResponse,
  VaultDetail,
  VaultSummary,
  WithdrawalPermit,
} from "./cardApiTypes"

export interface CardApiDeps {
  /** The base URL of `account-api` and of `card-api`, with no trailing slash. */
  accountApiUrl: string
  cardApiUrl: string
  fetch: typeof fetch
  /** Unix milliseconds. */
  now(): number
  /** 16 hex characters that never repeat. */
  nonce(): string
  timeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 20_000

/** `data.error` of a `card.refused` WalletError: the server's machine-readable code. */
export function cardRefusal(err: unknown): { status: number; error: string; data: unknown } | undefined {
  if (!(err instanceof WalletError) || err.code !== "card.refused") return undefined
  const { status, error, body } = err.data ?? {}
  let parsed: unknown
  try {
    parsed = body === undefined ? undefined : JSON.parse(body)
  } catch {
    parsed = undefined
  }
  return { status: Number(status), error: error ?? "", data: parsed }
}

export class CardApiClient {
  private session: { account: string; key: CardAuthKey } | undefined

  constructor(private readonly deps: CardApiDeps) {}

  /** Signs every later call as `account` with `key`. The server keys accounts by lowercase address. */
  useKey(account: string, key: CardAuthKey): void {
    this.session = { account, key }
  }

  get signedIn(): boolean {
    return this.session !== undefined
  }

  // ── Card auth (unsigned) ─────────────────────────────────────────────────────

  challenge(account: string): Promise<BindChallenge> {
    return this.call("account", "POST", "/auth/challenge", { account }, false)
  }

  bind(request: BindRequest): Promise<{ ok: true }> {
    return this.call("account", "POST", "/auth/bind", request, false)
  }

  // ── account-api ──────────────────────────────────────────────────────────────

  registerVault(request: RegisterVaultRequest): Promise<RegisterVaultResponse> {
    return this.call("account", "POST", "/vaults", request)
  }

  listVaults(): Promise<VaultSummary[]> {
    return this.call("account", "GET", "/vaults")
  }

  vault(address: string): Promise<VaultDetail> {
    return this.call("account", "GET", `/vaults/${address}`)
  }

  /** A 409 `not_available` carries `availableUnits` and `reasons` in its refusal body. */
  requestWithdrawal(vault: string, units: string): Promise<WithdrawalPermit> {
    return this.call("account", "POST", `/vaults/${vault}/withdrawals`, { units })
  }

  cosignAddCard(cardId: string): Promise<CardAddPermit> {
    return this.call("account", "POST", `/cards/${cardId}/cosign-add`, {})
  }

  listCards(): Promise<CardSummary[]> {
    return this.call("account", "GET", "/cards")
  }

  cardTransactions(cardId: string): Promise<CardTransaction[]> {
    return this.call("account", "GET", `/cards/${cardId}/transactions`)
  }

  decisions(cardId?: string): Promise<Decision[]> {
    return this.call(
      "account",
      "GET",
      cardId === undefined ? "/decisions" : `/decisions?card=${encodeURIComponent(cardId)}`,
    )
  }

  // ── card-api ─────────────────────────────────────────────────────────────────

  apply(application: Application, kycProof?: string): Promise<ApplicationResult> {
    return this.call("card", "POST", "/applications", {
      application,
      ...(kycProof === undefined ? {} : { kycProof }),
    })
  }

  application(): Promise<ApplicationResult> {
    return this.call("card", "GET", "/applications/me")
  }

  correctApplication(application: Application, kycProof?: string): Promise<ApplicationResult> {
    return this.call("card", "PUT", "/applications/me", {
      application,
      ...(kycProof === undefined ? {} : { kycProof }),
    })
  }

  updateContact(contact: { email?: string; phone?: string }): Promise<{ ok: true }> {
    return this.call("card", "PUT", "/contact", contact)
  }

  issueCard(vault: string): Promise<IssuedCard> {
    return this.call("card", "POST", "/cards", { vault })
  }

  lock(cardId: string): Promise<unknown> {
    return this.call("card", "POST", `/cards/${cardId}/lock`, {})
  }

  unlock(cardId: string): Promise<unknown> {
    return this.call("card", "POST", `/cards/${cardId}/unlock`, {})
  }

  replace(cardId: string): Promise<IssuedCard> {
    return this.call("card", "POST", `/cards/${cardId}/replace`, {})
  }

  cancel(cardId: string): Promise<unknown> {
    return this.call("card", "POST", `/cards/${cardId}/cancel`, {})
  }

  reportUnauthorized(cardId: string): Promise<unknown> {
    return this.call("card", "POST", `/cards/${cardId}/report-unauthorized`, {})
  }

  /** The tier 2 routes answer 501 with a code: `CARD_SECRETS_NOT_AVAILABLE` and the like. */
  secrets(cardId: string): Promise<unknown> {
    return this.call("card", "GET", `/cards/${cardId}/secrets`)
  }

  provision(cardId: string): Promise<unknown> {
    return this.call("card", "POST", `/cards/${cardId}/provision`, {})
  }

  dispute(body: Record<string, unknown>): Promise<unknown> {
    return this.call("card", "POST", "/disputes", body)
  }

  uploadDocument(body: Record<string, unknown>): Promise<unknown> {
    return this.call("card", "POST", "/documents", body)
  }

  eligibility(): Promise<unknown> {
    return this.call("card", "GET", "/eligibility")
  }

  // ── transport ────────────────────────────────────────────────────────────────

  private async call<T>(
    service: "account" | "card",
    method: "GET" | "POST" | "PUT",
    path: string,
    payload?: unknown,
    signed = true,
  ): Promise<T> {
    const { deps } = this
    const base = service === "account" ? deps.accountApiUrl : deps.cardApiUrl
    const body = payload === undefined ? "" : JSON.stringify(payload)
    const headers: Record<string, string> = {}
    if (body !== "") headers["content-type"] = "application/json"
    if (signed) {
      if (!this.session) throw new WalletError("card.unbound", `${method} ${path} needs a bound card auth key`)
      headers[CARD_AUTH_HEADER] = signCardRequest({
        key: this.session.key,
        account: this.session.account.toLowerCase(),
        method,
        path,
        body,
        unixMs: deps.now(),
        nonce: deps.nonce(),
      })
    }
    const controller = new AbortController()
    const answered = deps
      .fetch(`${base}${path}`, {
        method,
        headers,
        ...(body === "" ? {} : { body }),
        signal: controller.signal,
      })
      .then((res) => this.parse<T>(res, `${method} ${path}`))
    return within(answered, `card system ${path}`, { ms: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS }).finally(
      () => controller.abort(),
    )
  }

  private async parse<T>(res: Response, what: string): Promise<T> {
    const text = await res.text()
    let json: unknown
    try {
      json = text === "" ? undefined : JSON.parse(text)
    } catch {
      throw new WalletError("card.malformed", `${what}: the answer is not JSON`, {
        data: { status: String(res.status) },
      })
    }
    if (!res.ok) {
      const body = typeof json === "object" && json !== null ? (json as Record<string, unknown>) : {}
      throw new WalletError("card.refused", String(body.message ?? body.error ?? res.statusText), {
        data: { status: String(res.status), error: String(body.error ?? ""), body: text },
      })
    }
    return json as T
  }
}
