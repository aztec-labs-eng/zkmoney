// The HTTP client of the Card System's User Gateway (design section 5.7). It holds the session token.
import { WalletError } from "@obsidion/core/errors"

/** One P-256 passkey of the account. The app's adapter runs the WebAuthn ceremony; a test uses a node key. */
export interface PasskeySigner {
  /** The index of the passkey in the account's passkey set. */
  passkeyIndex: number
  /** Signs the UTF-8 bytes of `nonce` with P-256 and SHA-256, and returns the DER signature as hex. */
  signNonce(nonce: string): Promise<string>
}

export interface ApplicationInput {
  /** The application fields, encrypted to the provider. */
  encryptedPayload: unknown
  kycResult: Record<string, unknown>
  disclosuresAcceptedAt: string
  /** The account's signature over the application hash. */
  accountSignature: string
}

export interface ApplicationStatus {
  application: { status: string; created_at: string; updated_at: string } | null
  /** `status` is "delayed" when the application is approved but the card is not issued. */
  card: { id: string; status: string } | null
}

export interface CardRow {
  id: string
  status: string
  userLocked: boolean
  systemLocked: boolean
  providerStatus: string | null
  last4: string | null
  expiry: string | null
  issuedAt: string | null
  replacesCardId: string | null
  /** Needed to compute the card hash. The backend must return it in `GET /card`. */
  providerCardId: string | null
}

export interface CardTxn {
  txnId: string
  cardId: string
  status: string
  authorizedAt: string
  debited: bigint
  credited: bigint
  held: bigint
  display: unknown
}

export interface CardState {
  cards: CardRow[]
  /** The Card DB's view of the Vault: synced from the chain by the Vault Manager. */
  vault: {
    address: string
    tokensFinal: bigint
    tokensLatest: bigint
    credit: bigint
    shortfall: bigint
    withdrawals: unknown
    l2Time: string
  } | null
  txns: CardTxn[]
  pending: { txnId: string; amount: bigint; backing: bigint; authorizedAt: string }[]
}

export interface CardSecretsReply {
  encryptedPan: string
  encryptedCvc: string
  iv: string
}

/** The co-signature of `POST /withdraw/cosign`. */
export interface CosignReply {
  nonce: bigint
  expiresAt: bigint
  signature: { s: string; e: string }
  cosigner: { x: bigint; y: bigint }
}

type Json = Record<string, unknown>

/** A Buffer that went through `JSON.stringify` is `{type: "Buffer", data: number[]}`. */
function hexOf(v: unknown): string {
  if (typeof v === "string") return v
  const data = (v as { data?: number[] }).data
  if (Array.isArray(data)) return Buffer.from(data).toString("hex")
  throw new WalletError("card.requestFailed", "bad byte field in reply")
}

export class CardApi {
  private token: string | undefined

  constructor(private readonly origin: string, private readonly fetchFn: typeof fetch = fetch) {}

  get signedIn() {
    return this.token !== undefined
  }

  private async call(
    method: "GET" | "POST",
    path: string,
    body?: Json,
    auth = true,
  ): Promise<Json> {
    if (auth && this.token === undefined) throw new WalletError("card.notReady", "no card session")
    const res = await this.fetchFn(`${this.origin}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(auth ? { Authorization: `Bearer ${this.token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const out = parseJson(await res.text())
    if (!res.ok)
      throw new WalletError(
        "card.requestFailed",
        `${method} ${path} ${res.status} ${String(out.error ?? "")}`,
      )
    return out
  }

  /** Challenge, passkey signature, session. Returns the account's current L2 address. */
  async signIn(oxideAccount: string, passkey: PasskeySigner): Promise<{ l2Address: string }> {
    const { nonce } = (await this.call("POST", "/session/challenge", {}, false)) as {
      nonce: string
    }
    const signature = await passkey.signNonce(nonce)
    try {
      const s = (await this.call(
        "POST",
        "/session",
        { oxideAccount, nonce, passkeyIndex: passkey.passkeyIndex, signature },
        false,
      )) as { token: string; l2Address: string }
      this.token = s.token
      return { l2Address: s.l2Address }
    } catch (e) {
      if (e instanceof WalletError && / 401 /.test(e.detail ?? ""))
        throw new WalletError("card.signInFailed", e.detail)
      throw e
    }
  }

  signOut() {
    this.token = undefined
  }

  config() {
    return this.call("GET", "/config", undefined, false) as Promise<{
      provider: string
      cosigner?: { x: string; y: string }
      /** The Vault program on Aztec: absent on the fake L2. */
      token?: string
      batcher?: string
      signerRegistry?: string
    }>
  }

  async apply(input: ApplicationInput) {
    return (await this.call("POST", "/application", { ...input })) as {
      status: string
      receivedAt: string
    }
  }

  async application(): Promise<ApplicationStatus> {
    return (await this.call("GET", "/application")) as unknown as ApplicationStatus
  }

  async registerVault(v: { address: string; secret: string; keepKeys: boolean }) {
    return (await this.call("POST", "/vault/register", { ...v })) as { vaultId: string }
  }

  async lock() {
    await this.call("POST", "/card/lock", {})
  }

  async unlock() {
    await this.call("POST", "/card/unlock", {})
  }

  async replace() {
    await this.call("POST", "/card/replace", {})
  }

  async cancel() {
    await this.call("POST", "/card/cancel", {})
  }

  async secrets(sessionId: string): Promise<CardSecretsReply> {
    return (await this.call("POST", "/card/secrets", { sessionId })) as unknown as CardSecretsReply
  }

  async card(): Promise<CardState> {
    const j = (await this.call("GET", "/card")) as {
      cards: Record<string, unknown>[]
      vault: Record<string, unknown> | null
      txns: Record<string, unknown>[]
      pending: Record<string, unknown>[]
    }
    const big = (v: unknown) => BigInt(String(v ?? 0))
    return {
      cards: j.cards.map((c) => ({
        id: String(c.id),
        status: String(c.status),
        userLocked: c.user_locked === true,
        systemLocked: c.system_locked === true,
        providerStatus: (c.provider_status as string | null) ?? null,
        last4: (c.last4 as string | null) ?? null,
        expiry: (c.expiry as string | null) ?? null,
        issuedAt: (c.issued_at as string | null) ?? null,
        replacesCardId:
          c.replaces_card_id === null || c.replaces_card_id === undefined
            ? null
            : String(c.replaces_card_id),
        providerCardId: (c.provider_card_id as string | null) ?? null,
      })),
      vault: j.vault && {
        address: String(j.vault.address),
        tokensFinal: big(j.vault.tokens_final),
        tokensLatest: big(j.vault.tokens_latest),
        credit: big(j.vault.credit),
        shortfall: big(j.vault.shortfall),
        withdrawals: j.vault.withdrawals,
        l2Time: String(j.vault.l2_time),
      },
      txns: j.txns.map((t) => ({
        txnId: String(t.txn_id),
        cardId: String(t.card_id),
        status: String(t.status),
        authorizedAt: String(t.authorized_at),
        debited: big(t.debited),
        credited: big(t.credited),
        held: big(t.held),
        display: t.display,
      })),
      pending: j.pending.map((p) => ({
        txnId: String(p.txn_id),
        amount: big(p.amount),
        backing: big(p.backing),
        authorizedAt: String(p.authorized_at),
      })),
    }
  }

  async cosign(amount: bigint, recipient: string): Promise<CosignReply> {
    const j = (await this.call("POST", "/withdraw/cosign", {
      amount: String(amount),
      recipient,
    })) as {
      nonce: string
      expiresAt: string
      signature: { s: unknown; e: unknown }
      cosigner: { x: string; y: string }
    }
    return {
      nonce: BigInt(j.nonce),
      expiresAt: BigInt(j.expiresAt),
      signature: { s: hexOf(j.signature.s), e: hexOf(j.signature.e) },
      cosigner: { x: BigInt(j.cosigner.x), y: BigInt(j.cosigner.y) },
    }
  }
}

/** A parser: a reply that is not a JSON object has no fields. */
function parseJson(text: string): Json {
  try {
    const v: unknown = JSON.parse(text)
    return typeof v === "object" && v !== null ? (v as Json) : {}
  } catch {
    return {}
  }
}
