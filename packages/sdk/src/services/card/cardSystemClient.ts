/** The wallet's client of the Card System APIs. Each request carries a Schnorr signature of the card key. */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import { sha256 } from "@aztec-labs/foundation/crypto/sha256"
import type { CardKey } from "./cardKeys.js"

export interface CardSystemUrls {
  cardApi: string
  accountApi: string
}

/** The text that a request signature covers; the Card System rebuilds it the same way. */
export function cardRequestText(method: string, path: string, time: string, body: string): string {
  return `${method.toUpperCase()}\n${path}\n${time}\n${body}`
}

export async function signCardRequest(
  key: Pick<CardKey, "privateKey" | "publicKey">,
  method: string,
  path: string,
  body: string,
  now: number,
): Promise<Record<string, string>> {
  const time = String(now)
  const message = Fr.fromBufferReduce(
    sha256(Buffer.from(cardRequestText(method, path, time, body), "utf8")),
  )
  const signature = await new Schnorr().constructSignature(message, key.privateKey)
  return {
    "x-card-key": `${key.publicKey.x.toString()}:${key.publicKey.y.toString()}`,
    "x-card-time": time,
    "x-card-sig": signature.toBuffer().toString("hex"),
  }
}

export class CardSystemError extends Error {
  readonly status: number
  readonly body: unknown
  constructor(status: number, body: unknown) {
    super(`Card System answered ${status}`)
    this.status = status
    this.body = body
  }
}

export interface CardRow {
  card_id: string
  status: string
  user_locked: boolean
  provider_status: string
  last4: string | null
  vault: string | null
}

/** Cents as decimal strings. */
export interface VaultView {
  funds: Record<
    | "onChain"
    | "pendingOut"
    | "backing"
    | "owed"
    | "exits"
    | "holdback"
    | "shortfall"
    | "notFinal"
    | "available",
    string
  >
  txns: {
    provider_txn_id: string
    kind: string
    status: string
    authorized_at: string
    auth_amount: string
    settled_amount: string
    merchant: Record<string, unknown> | null
  }[]
  declines: { provider_txn_id: string; reason: string; amount: string; decided_at: string }[]
  deposits: { tx_hash: string; amount: string; block_number: string; final: boolean }[]
}

export interface Cosignature {
  amountUnits: string
  nonce: string
  expiry: string
  signature: string[]
}

export interface CardSystemDeps {
  fetch: typeof fetch
  now: () => number
}

export class CardSystemClient {
  private readonly urls: CardSystemUrls
  private readonly key: Pick<CardKey, "privateKey" | "publicKey">
  private readonly deps: CardSystemDeps

  constructor(
    urls: CardSystemUrls,
    key: Pick<CardKey, "privateKey" | "publicKey">,
    deps: CardSystemDeps,
  ) {
    this.urls = urls
    this.key = key
    this.deps = deps
  }

  private async call<T>(base: string, method: string, path: string, body?: unknown): Promise<T> {
    const raw = body === undefined ? "" : JSON.stringify(body)
    const headers = await signCardRequest(
      this.key,
      method,
      path.split("?")[0],
      raw,
      this.deps.now(),
    )
    const response = await this.deps.fetch(`${base}${path}`, {
      method,
      headers: { ...headers, ...(raw === "" ? {} : { "content-type": "application/json" }) },
      body: raw === "" ? undefined : raw,
    })
    const parsed: unknown = await response.json().catch(() => undefined)
    if (!response.ok) throw new CardSystemError(response.status, parsed)
    return parsed as T
  }

  apply(input: {
    fields: Record<string, unknown>
    kycProofHash: string
    disclosures: { accepted: string[]; at: string }
  }) {
    return this.call<{ status: string }>(this.urls.cardApi, "POST", "/apply", input)
  }
  application() {
    return this.call<{ status: string }>(this.urls.cardApi, "GET", "/application")
  }
  issueCard() {
    return this.call<{ cardId: string; status: string }>(this.urls.cardApi, "POST", "/cards")
  }
  cards() {
    return this.call<{ cards: CardRow[] }>(this.urls.cardApi, "GET", "/cards")
  }
  register(cardId: string, input: { vault: string; privacyKeysEnc: string; sender?: string }) {
    return this.call<{ status: string; cardRef?: string }>(
      this.urls.cardApi,
      "POST",
      `/cards/${cardId}/register`,
      input,
    )
  }
  lock(cardId: string) {
    return this.call<{ locked: boolean }>(this.urls.cardApi, "POST", `/cards/${cardId}/lock`)
  }
  unlock(cardId: string) {
    return this.call<{ locked: boolean }>(this.urls.cardApi, "POST", `/cards/${cardId}/unlock`)
  }
  replace(cardId: string) {
    return this.call<{ cardId: string; status: string }>(
      this.urls.cardApi,
      "POST",
      `/cards/${cardId}/replace`,
    )
  }
  setCaps(input: { vault: string; perTxn: string; perDay: string; version: number }) {
    return this.call<{ applied: boolean }>(this.urls.cardApi, "PUT", "/caps", input)
  }
  vault(vault: string) {
    return this.call<VaultView>(this.urls.accountApi, "GET", `/vaults/${vault}`)
  }
  cosignWithdrawal(vault: string, input: { amount: string; recipient: string }) {
    return this.call<Cosignature>(
      this.urls.accountApi,
      "POST",
      `/vaults/${vault}/withdrawals`,
      input,
    )
  }
}
