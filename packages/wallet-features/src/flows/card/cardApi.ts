/**
 * The Card System client: every request carries `X-Card-Auth: <pubkey>.<time>.<signature>`, an Ed25519 signature
 * with the card auth key over `<method> <path> <time> <sha256(body)>` (zkmoney-card `user_api.ts`).
 */
import { ed25519 } from "@noble/curves/ed25519"
import { sha256 } from "@aztec-labs/foundation/crypto/sha256"

export type CardApiOptions = {
  /** The user API origin, e.g. `https://card.dev.zk.money`. */
  apiUrl: string
  /** The cosigner origin. */
  cosignerUrl: string
  /** The 32-byte card auth seed (`cardAuthSeedOf`). */
  seed: Uint8Array
  /** Unix seconds. */
  now?: () => number
  fetch?: typeof fetch
}

export type CardReply = { status: number; body: Record<string, unknown> }

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex")

export class CardApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly body: Record<string, unknown>,
  ) {
    super(`Card System refused the request: ${code} (${status})`)
  }
}

/** The header that the Card System checks. */
export function cardAuthHeader(
  seed: Uint8Array,
  method: string,
  path: string,
  body: string,
  time: number,
): string {
  const digest = hex(sha256(Buffer.from(body, "utf8")))
  const message = new TextEncoder().encode(`${method} ${path} ${time} ${digest}`)
  return `${hex(ed25519.getPublicKey(seed))}.${time}.${hex(ed25519.sign(message, seed))}`
}

export function cardApi(o: CardApiOptions) {
  const doFetch = o.fetch ?? fetch
  const now = o.now ?? (() => Math.floor(Date.now() / 1000))
  const call = async (
    base: string,
    method: string,
    path: string,
    body?: object,
  ): Promise<CardReply> => {
    const raw = body === undefined ? "" : JSON.stringify(body)
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Card-Auth": cardAuthHeader(o.seed, method, path, raw, now()),
      },
      body: method === "GET" ? undefined : raw,
    })
    const text = await res.text()
    const reply = {
      status: res.status,
      body: text === "" ? {} : (JSON.parse(text) as Record<string, unknown>),
    }
    // A refused lock, registration or session must never look like a success.
    if (method !== "GET" && reply.status >= 400) {
      throw new CardApiError(reply.status, String(reply.body.error ?? "failed"), reply.body)
    }
    return reply
  }
  return {
    config: async () =>
      (await doFetch(`${o.apiUrl}/v1/config`)).json() as Promise<Record<string, string>>,
    session: (account: string) => call(o.apiUrl, "POST", "/v1/session", { account }),
    apply: (kycRef: string) =>
      call(o.apiUrl, "POST", "/v1/apply", { kycRef, acceptedTerms: "yes" }),
    issue: () => call(o.apiUrl, "POST", "/v1/cards/issue"),
    register: (r: { vault: string; pocket: string; keys: string; cardId: string }) =>
      call(o.apiUrl, "POST", "/v1/vaults/register", r),
    lock: () => call(o.apiUrl, "POST", "/v1/cards/lock"),
    unlock: () => call(o.apiUrl, "POST", "/v1/cards/unlock"),
    replace: () => call(o.apiUrl, "POST", "/v1/cards/replace"),
    overview: () => call(o.apiUrl, "GET", "/v1/overview"),
    cosign: (amountCents: bigint, to: string) =>
      call(o.cosignerUrl, "POST", "/v1/withdrawals/cosign", { amount: amountCents.toString(), to }),
  }
}

export type CardApi = ReturnType<typeof cardApi>
