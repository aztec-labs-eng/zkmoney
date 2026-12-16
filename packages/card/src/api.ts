// The HTTP client of the Card API (api.md). Every call except the two auth calls carries the card auth signature.
import { signRequest, type BindBody } from "./auth.js"
import { toHex, type P256Signer } from "./p256.js"
import type { WireInstance, WireKeys } from "./wire.js"

export type FetchResponse = { status: number; text(): Promise<string> }
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<FetchResponse>

export type ApiErrorBody = { code: string; message: string; [extra: string]: unknown }

export class CardApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: ApiErrorBody | undefined,
  ) {
    super(message)
    this.name = "CardApiError"
  }
}

export type Challenge = { serverSalt: string; nonce: string; expiresAt: string }

export type ApplicationStatus = "received" | "pending" | "approved" | "declined" | "finalized"
export type ApplicationState = { status: ApplicationStatus; reason?: string }

export type ApplicationInput = {
  kycProof: string
  phone: string
  email: string
  disclosuresAccepted: true
}

export type CardStatus =
  | "issuing"
  | "active"
  | "locked_user"
  | "locked_provider"
  | "blocked"
  | "cancelled"
  | "locked_exit"

export type CardRow = {
  cardId: string
  last4?: string
  status: CardStatus
  issuedAt: string
  replacedBy?: string
  vault: string
}

export type BindingWire = { card: string; slot: number; key: { x: string; y: string }; sig: string }
export type CosignatureWire = { nonce: string; expiry: string; key: { x: string; y: string }; sig: string }

export type BlockerKind =
  | "open_purchase"
  | "payment_not_final"
  | "forced_charge_reserve"
  | "deposit_not_final"
  | "exit_pending"

export type VaultSummary = {
  availableCents: string
  spendableNowCents: string
  withdrawableCents: string
  reservedCents: string
  owedCents: string
  shortfallCents: string
  bufferCents: string
  pendingDeposits: { amountCents: string; availableAt: string }[]
  blockers: { kind: BlockerKind; amountCents: string }[]
  caps: {
    perTxn: string
    perDay: string
    next?: { perTxn: string; perDay: string; appliesAt: string }
  }
  exit?: { amountUnits: string; payoutAt: string }
}

export type TxnStatus = "pending" | "settled" | "declined" | "reversed" | "refunded"

export type Transaction = {
  txnId: string
  cardId: string
  authTime: string
  status: TxnStatus
  amountCents: string
  capturedCents: string
  creditedCents: string
  merchant: { name: string; category: string; city?: string; country?: string }
  localAmount?: string
  fxFee?: string
  declineReason?: string
}

export type RegisterBody = {
  vault: string
  instance: WireInstance
  privacyKeys: WireKeys
  retainKeys: boolean
}

export type CardApiOptions = {
  baseUrl: string
  /** The account's current L2 address. */
  account: string
  /** The co-signer's base URL, when it is not the Card API's. */
  cosignUrl?: string
  /** Sends and signs a fresh random `x-card-nonce` with each request. On unless it is `false`. */
  requestNonce?: boolean
  fetch?: FetchLike
  /** Wall clock in seconds. */
  now?: () => number
}

/** 16 random bytes as hex. */
function randomNonce(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)))
}

const defaultFetch: FetchLike = (url, init) => fetch(url, init)

export class CardApi {
  private key: P256Signer | undefined
  private readonly doFetch: FetchLike
  private readonly now: () => number

  constructor(private readonly opts: CardApiOptions) {
    this.doFetch = opts.fetch ?? defaultFetch
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000))
  }

  get account(): string {
    return this.opts.account
  }

  /** Installs the card auth key that signs each later request. */
  useKey(key: P256Signer): void {
    this.key = key
  }

  get hasKey(): boolean {
    return this.key !== undefined
  }

  private async send<T>(
    method: string,
    path: string,
    body: unknown,
    signed: boolean,
    base = this.opts.baseUrl,
  ): Promise<T> {
    const text = body === undefined ? "" : JSON.stringify(body)
    const headers: Record<string, string> = { accept: "application/json" }
    if (body !== undefined) headers["content-type"] = "application/json"
    if (signed) {
      if (!this.key) throw new Error("The card auth key is not set. Bind the account first.")
      Object.assign(
        headers,
        signRequest(
          this.key,
          this.opts.account,
          method,
          path,
          text,
          this.now(),
          this.opts.requestNonce === false ? undefined : randomNonce(),
        ),
      )
    }
    const res = await this.doFetch(`${base}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: text }),
    })
    const raw = await res.text()
    let parsed: unknown
    try {
      parsed = raw === "" ? undefined : JSON.parse(raw)
    } catch {
      parsed = undefined
    }
    if (res.status < 200 || res.status >= 300) {
      const err = parsed as ApiErrorBody | undefined
      throw new CardApiError(
        res.status,
        err?.code ?? "http_error",
        err?.message ?? `The Card API answered ${res.status}.`,
        err,
      )
    }
    return parsed as T
  }

  // Auth
  challenge(): Promise<Challenge> {
    return this.send("POST", "/auth/challenge", { account: this.opts.account }, false)
  }
  bind(body: BindBody): Promise<{ ok: true }> {
    return this.send("POST", "/auth/bind", body, false)
  }

  // Application
  apply(input: ApplicationInput): Promise<{ status: "received"; applicationId: string }> {
    return this.send("POST", "/applications", input, true)
  }
  correctApplication(fields: Partial<ApplicationInput>): Promise<unknown> {
    return this.send("PATCH", "/applications", fields, true)
  }
  application(): Promise<ApplicationState> {
    return this.send("GET", "/applications", undefined, true)
  }

  // Cards
  issue(vault: string, vaultCreateTxHash: string): Promise<{ cardId: string; status: CardStatus }> {
    return this.send("POST", "/cards/issue", { vault, vaultCreateTxHash }, true)
  }
  binding(cardId: string): Promise<BindingWire> {
    return this.send("GET", `/cards/${cardId}/binding`, undefined, true)
  }
  cosignAddCard(vault: string, cardId: string): Promise<CosignatureWire> {
    return this.send("POST", "/cosign/add-card", { vault, cardId }, true, this.opts.cosignUrl)
  }
  registerVault(body: RegisterBody): Promise<{ registered: true }> {
    return this.send("POST", "/vaults/register", body, true)
  }
  cards(): Promise<CardRow[]> {
    return this.send("GET", "/cards", undefined, true)
  }
  lock(cardId: string): Promise<{ status: CardStatus }> {
    return this.send("POST", `/cards/${cardId}/lock`, undefined, true)
  }
  unlock(cardId: string): Promise<{ status: CardStatus }> {
    return this.send("POST", `/cards/${cardId}/unlock`, undefined, true)
  }
  replace(cardId: string): Promise<{ cardId: string }> {
    return this.send("POST", `/cards/${cardId}/replace`, undefined, true)
  }
  reportUnauthorized(cardId: string): Promise<unknown> {
    return this.send("POST", `/cards/${cardId}/report-unauthorized`, undefined, true)
  }
  cardDetails(cardId: string): Promise<unknown> {
    return this.send("GET", `/cards/${cardId}/details`, undefined, true)
  }

  // Vault and activity
  vault(vault: string): Promise<VaultSummary> {
    return this.send("GET", `/vaults/${vault}`, undefined, true)
  }
  transactions(vault: string): Promise<Transaction[]> {
    return this.send("GET", `/vaults/${vault}/transactions`, undefined, true)
  }

  // Withdrawals
  cosignWithdraw(vault: string, amountUnits: bigint): Promise<CosignatureWire> {
    return this.send(
      "POST",
      "/cosign/withdraw",
      { vault, amountUnits: amountUnits.toString() },
      true,
      this.opts.cosignUrl,
    )
  }
}

/** The fake Rain sandbox API. It creates provider events and never touches the chain. */
export type SandboxAction =
  | { op: "authorize"; cardId: string; amountCents: string; mcc?: string; merchant?: string }
  | { op: "clear"; txnId: string; amountCents: string }
  | { op: "refund"; txnId?: string; cardId: string; amountCents: string }
  | { op: "reverse"; txnId: string }
  | { op: "expire"; txnId: string }
  | { op: "force-capture"; cardId: string; amountCents: string; merchant?: string }

export class SandboxApi {
  private readonly doFetch: FetchLike
  constructor(private readonly opts: { baseUrl: string; apiKey?: string; fetch?: FetchLike }) {
    this.doFetch = opts.fetch ?? defaultFetch
  }

  async run(action: SandboxAction): Promise<unknown> {
    const { op, ...body } = action
    const res = await this.doFetch(`${this.opts.baseUrl}/sandbox/${op}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        ...(this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
    })
    const raw = await res.text()
    if (res.status < 200 || res.status >= 300) {
      throw new CardApiError(res.status, "sandbox_error", raw || `The sandbox answered ${res.status}.`, undefined)
    }
    return raw === "" ? undefined : JSON.parse(raw)
  }
}
