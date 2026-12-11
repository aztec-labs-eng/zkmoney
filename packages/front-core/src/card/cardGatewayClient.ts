/**
 * CardGatewayClient drives the Card System's User Gateway (zkmoney-card system-design §5.1). It holds no secret: the
 * card auth key signs each challenge in sdk/card, and a passkey signs the binding. It never retries; the owning
 * Query or Task retries. A refusal throws `card.refused` with `data.status` and `data.error`.
 */
import { WalletError } from "../engine/errors"
import { within } from "../engine/runtime/runtime"

/** A WebAuthn assertion, each field base64url. */
export interface CardAssertion {
  authenticatorData: string
  clientDataJSON: string
  signature: string
}

export interface CardApplication {
  /** The OxideAccount, 0x and 40 hex characters. */
  oxideAccount: string
  /** The card auth public key, base64url of 32 bytes. */
  cardAuthPub: string
  /** A current passkey's assertion over the binding digest. */
  assertion: CardAssertion
  /** A server challenge (base64url) and the card auth key's signature of it. */
  challenge: string
  challengeSignature: string
  kycProof: unknown
  /** The fields the provider needs. The Card System keeps none of them. */
  application: Record<string, unknown>
  /** The disclosures that the user accepted, with their versions. */
  disclosures: Record<string, string>
}

export type CardStatus = "issuing" | "issued" | "active" | "cancelled"

export interface CardView {
  cardId: string
  status: CardStatus
  last4: string | null
  providerCardId: string | null
  vault: string | null
  locked: boolean
  liftable: boolean
}

export interface CardSummary {
  card: CardView | null
  /** The provider failed to issue an approved card; it comes when the provider recovers. */
  delayed: boolean
  /** False when the Card System does not hold the Vault keys: register again, with no user step. */
  keysLoaded: boolean
  /** An unpaid shortfall, in cents, as a decimal string. */
  owedCents: string
  history: CardView[]
}

export interface Cosignature {
  vault: string
  amountCents: string
  nonce: string
  expiry: string
  signature: string[]
}

export type WithdrawalAnswer =
  | { ok: true; cosignature: Cosignature }
  | { ok: false; maxCents: string }

export interface VaultKeyEnvelope {
  kmsKeyId: string
  wrappedKey: string
  nonce: string
  ciphertext: string
}

export class CardGatewayClient {
  private readonly baseUrl: string
  private readonly timeoutMs: number
  private token: string | undefined

  constructor(baseUrl: string, { timeoutMs = 15_000 }: { timeoutMs?: number } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, "")
    this.timeoutMs = timeoutMs
  }

  async eligible(country: string): Promise<boolean> {
    const { eligible } = await this.call<{ eligible?: unknown }>(
      "GET",
      `/card/eligibility?country=${encodeURIComponent(country)}`,
    )
    if (typeof eligible !== "boolean") throw new WalletError("card.malformed", "/card/eligibility")
    return eligible
  }

  /** A fresh one-use server challenge, base64url of 32 bytes. */
  async challenge(): Promise<string> {
    const { challenge } = await this.call<{ challenge?: unknown }>("POST", "/card/challenge")
    if (typeof challenge !== "string") throw new WalletError("card.malformed", "/card/challenge")
    return challenge
  }

  /** Sends the application. A repeat from the same account returns the first application. */
  async apply(application: CardApplication): Promise<{ status: string }> {
    return this.call("POST", "/card/applications", application)
  }

  /** Opens a 15-minute session with the card auth key's signature of a challenge. */
  async openSession(oxideAccount: string, challenge: string, signature: string): Promise<void> {
    const { token } = await this.call<{ token?: unknown }>("POST", "/card/session", {
      oxideAccount,
      challenge,
      signature,
    })
    if (typeof token !== "string") throw new WalletError("card.malformed", "/card/session")
    this.token = token
  }

  get hasSession(): boolean {
    return this.token !== undefined
  }

  applicationStatus(): Promise<{ status: string; reason?: string }> {
    return this.call("GET", "/card/applications")
  }
  issue(): Promise<CardView> {
    return this.call("POST", "/card/issue")
  }
  registerVault(
    vault: string,
    envelope: VaultKeyEnvelope,
    persist: boolean,
  ): Promise<{ status: string }> {
    return this.call("POST", "/card/vaults", { vault, envelope, persist })
  }
  summary(): Promise<CardSummary> {
    return this.call("GET", "/card")
  }
  transactions(cursor?: string): Promise<unknown[]> {
    return this.call(
      "GET",
      `/card/transactions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    )
  }
  transaction(id: string): Promise<unknown> {
    return this.call("GET", `/card/transactions/${encodeURIComponent(id)}`)
  }
  lock(): Promise<{ locked: boolean }> {
    return this.call("POST", "/card/lock")
  }
  unlock(): Promise<{ locked: boolean }> {
    return this.call("POST", "/card/unlock")
  }
  replace(): Promise<CardView> {
    return this.call("POST", "/card/replace")
  }
  /** The provider's encrypted card details for a session that only the app can open. */
  revealSession(sessionId: string): Promise<{ encryptedPan: unknown; encryptedCvc: unknown }> {
    return this.call("POST", "/card/reveal-session", { sessionId })
  }
  dispute(
    transactionId: string,
    body: { disputeType?: string; textEvidence?: string },
  ): Promise<unknown> {
    return this.call(
      "POST",
      `/card/transactions/${encodeURIComponent(transactionId)}/disputes`,
      body,
    )
  }
  /** A co-signature for a fast withdrawal, or the most that can be withdrawn now. */
  withdraw(amountCents: bigint): Promise<WithdrawalAnswer> {
    return this.call("POST", "/card/withdrawals", { amountCents: amountCents.toString() })
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const controller = new AbortController()
    const answered = fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    }).then((res) => this.parse<T>(res, path))
    return within(answered, `card-gateway ${path}`, { ms: this.timeoutMs }).finally(() =>
      controller.abort(),
    )
  }

  private async parse<T>(res: Response, path: string): Promise<T> {
    let body: unknown
    try {
      body = await res.json()
    } catch {
      throw new WalletError("card.malformed", path)
    }
    if (!res.ok) {
      const error =
        typeof body === "object" && body !== null && "error" in body
          ? String((body as { error: unknown }).error)
          : ""
      if (res.status === 401) this.token = undefined
      throw new WalletError("card.refused", path, { data: { status: String(res.status), error } })
    }
    return body as T
  }
}
