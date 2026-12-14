import { WalletError } from "@obsidion/core/errors"
import { signRequest, type CardAuthKey, type PublicPoint } from "./cardAuth.js"
import { DEFAULT_CARD_API_URL } from "./constants.js"
import type {
  Application,
  ApplyRequest,
  CardCosign,
  CardInfo,
  HistoryItem,
  RegisterRequest,
  VaultView,
  WithdrawCosign,
} from "./types.js"

export interface CardClientOptions {
  /** The card-api's base URL. Local default `http://127.0.0.1:21110`. */
  baseUrl?: string
  /** The account's L2 address, 0x hex. */
  account: string
  key: CardAuthKey
  fetch?: typeof fetch
  now?: () => number
}

/** The card-api over HTTP. Each route but `/health` and `/auth/bind` carries signed headers. */
export class CardClient {
  readonly baseUrl: string
  private readonly account: string
  private readonly key: CardAuthKey
  private readonly doFetch: typeof fetch
  private readonly now: () => number

  constructor(opts: CardClientOptions) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_CARD_API_URL).replace(/\/+$/, "")
    this.account = opts.account
    this.key = opts.key
    this.doFetch = opts.fetch ?? ((...a) => fetch(...a))
    this.now = opts.now ?? Date.now
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown, signed = true) {
    const text = body === undefined ? "" : JSON.stringify(body)
    const headers: Record<string, string> = { accept: "application/json" }
    if (body !== undefined) headers["content-type"] = "application/json"
    if (signed) {
      Object.assign(
        headers,
        await signRequest(this.key, this.account, method, path, this.now(), text),
      )
    }
    let res: Response
    try {
      res = await this.doFetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: text }),
      })
    } catch (cause) {
      throw new WalletError("card.unreachable", path, { cause })
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "")
      throw new WalletError("card.refused", `${method} ${path} ${res.status} ${detail}`.trim(), {
        data: { status: String(res.status) },
      })
    }
    return (await res.json()) as T
  }

  health() {
    return this.call<{ ok: boolean }>("GET", "/health", undefined, false)
  }

  /**
   * Binds the card auth key to the account. `proof` is the account's signature over
   * `bind(card_auth_pub, account)`; the app produces it with the account's passkey.
   */
  bind(cardAuthPub: PublicPoint, proof: string) {
    return this.call<{ bound: boolean }>(
      "POST",
      "/auth/bind",
      { account: this.account, cardAuthPub, proof },
      false,
    )
  }

  apply(req: ApplyRequest) {
    return this.call<{ applicationId: string; status: Application["status"] }>(
      "POST",
      "/apply",
      req,
    )
  }
  application() {
    return this.call<Application>("GET", "/application")
  }
  cards() {
    return this.call<CardInfo[]>("GET", "/cards")
  }
  lock(cardId: string) {
    return this.call<CardInfo>("POST", `/cards/${encodeURIComponent(cardId)}/lock`)
  }
  unlock(cardId: string) {
    return this.call<CardInfo>("POST", `/cards/${encodeURIComponent(cardId)}/unlock`)
  }
  replace(cardId: string) {
    return this.call<CardInfo>("POST", `/cards/${encodeURIComponent(cardId)}/replace`)
  }
  /** The provider-encrypted card details for the holder of `ephemeralPub`. */
  reveal(cardId: string, ephemeralPub: string) {
    return this.call<{ ciphertext: string }>(
      "POST",
      `/cards/${encodeURIComponent(cardId)}/reveal`,
      { ephemeralPub },
    )
  }
  vault() {
    return this.call<VaultView>("GET", "/vault")
  }
  history() {
    return this.call<HistoryItem[]>("GET", "/vault/history")
  }
  register(req: RegisterRequest) {
    return this.call<{ registered: boolean }>("POST", "/vault/register", req)
  }
  cardCosign(cardId: string) {
    return this.call<CardCosign>("POST", "/vault/card-cosign", { cardId })
  }
  withdrawCosign(amount: bigint) {
    return this.call<WithdrawCosign>("POST", "/vault/withdraw-cosign", {
      amount: amount.toString(),
    })
  }
}
