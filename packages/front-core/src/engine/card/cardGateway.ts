/**
 * The HTTP client of the Card System's User Gateway (zk.money Card System, system design 5.1). A Service: it holds
 * the base URL, the fetch function and the session token, and each method is one allowlisted call.
 *
 * The User Gateway never sees the card number, the Vault keys in clear, or the account's keys.
 */

export type CardStatus = "issuing" | "issued" | "active" | "cancelled"

export type CardView = {
  cardId: string
  status: CardStatus
  last4: string | null
  vault: string | null
  /** The provider's card id. The card key on the Vault is a hash of it. */
  providerCardId?: string
  locks: string[]
  /** False when the Vault Manager lost the Vault keys: the app registers the Vault again with no user step. */
  keysLoaded: boolean
}

export type CardTransaction = {
  id: string
  spend: {
    amount: number
    currency: string
    status: "pending" | "reversed" | "declined" | "completed"
    merchantName?: string
    merchantCategoryCode?: string
    localAmount?: number
    localCurrency?: string
    authorizedAt?: string
    postedAt?: string
  }
}

export type VaultEnvelope = {
  kmsKeyId: string
  wrappedKey: string
  nonce: string
  ciphertext: string
}

export type Cosignature =
  | { ok: true; nonce: string; expiry: string; signature: string }
  | { ok: false; maxAmount: string; reason: string }

export class CardGatewayError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

export class CardGatewayClient {
  private token: string | undefined
  private readonly baseUrl: string
  private readonly fetchFn: Fetch

  constructor(baseUrl: string, fetchFn: Fetch) {
    this.baseUrl = baseUrl.replace(/\/$/, "")
    this.fetchFn = fetchFn
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { "Content-Type": "application/json" }
    if (this.token) headers.authorization = `Bearer ${this.token}`
    const response = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    if (!response.ok) throw new CardGatewayError(response.status, text)
    return (text ? JSON.parse(text) : undefined) as T
  }

  eligibility(country: string) {
    return this.call<{ eligible: boolean }>(
      "GET",
      `/card/eligibility?country=${encodeURIComponent(country)}`,
    )
  }

  challenge(oxideAccount: string) {
    return this.call<{ challenge: string }>("POST", "/card/session/challenge", { oxideAccount })
  }

  /** Opens a session with a signed challenge. Sessions last 15 minutes. */
  async openSession(oxideAccount: string, challenge: string, signature: string): Promise<void> {
    const { token } = await this.call<{ token: string }>("POST", "/card/session", {
      oxideAccount,
      challenge,
      signature,
    })
    this.token = token
  }

  apply(application: Record<string, unknown>) {
    return this.call<{ userId: string; status: string }>("POST", "/card/applications", application)
  }

  applicationStatus() {
    return this.call<string>("GET", "/card/applications")
  }

  issue() {
    return this.call<CardView>("POST", "/card/issue", {})
  }

  cards() {
    return this.call<CardView[]>("GET", "/card")
  }

  registerVault(cardId: string, vault: string, envelope: VaultEnvelope, persist: boolean) {
    return this.call<{ ok: boolean }>("POST", "/card/vaults", { cardId, vault, envelope, persist })
  }

  transactions() {
    return this.call<CardTransaction[]>("GET", "/card/transactions")
  }

  transaction(id: string) {
    return this.call<CardTransaction>("GET", `/card/transactions/${encodeURIComponent(id)}`)
  }

  lock(cardId: string) {
    return this.call<{ locked: boolean }>("POST", "/card/lock", { cardId })
  }

  unlock(cardId: string) {
    return this.call<{ locked: boolean; reason?: string }>("POST", "/card/unlock", { cardId })
  }

  replace(cardId: string) {
    return this.call<CardView>("POST", "/card/replace", { cardId })
  }

  revealSession(cardId: string, sessionId: string) {
    return this.call<unknown>("POST", "/card/reveal-session", { cardId, sessionId })
  }

  dispute(txnId: string, reason: string, unauthorized: boolean) {
    return this.call<unknown>("POST", `/card/transactions/${encodeURIComponent(txnId)}/disputes`, {
      reason,
      unauthorized,
    })
  }

  /** Asks for a co-signature of a fast withdrawal (system design 9.9). */
  cosign(vault: string, amount: bigint) {
    return this.call<Cosignature>("POST", "/card/withdrawals", { vault, amount: amount.toString() })
  }

  shortfall() {
    return this.call<{ owed: string; repaid: string }>("GET", "/card/shortfall")
  }
}
