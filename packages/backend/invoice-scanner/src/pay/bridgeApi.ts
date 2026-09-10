/**
 * Bridge over HTTP. The only place in the service that holds the API key.
 *
 * External accounts are created under our own customer, because the supplier is a third party who
 * never signs up: `POST /v0/customers/{id}/external_accounts`. Transfers are top level.
 *
 * Every mutating call carries an `Idempotency-Key` chosen by the caller from the payout's own
 * inputs, so a retry after a timeout joins the first attempt rather than paying twice. That is the
 * one property worth more than anything else here, since the failure it prevents is a duplicate
 * transfer that has already left.
 */

import type {
  BridgeApi,
  ExternalAccount,
  ExternalAccountRequest,
  Transfer,
  TransferRequest,
} from "./payout.js"

export const BRIDGE_BASE_URL = "https://api.bridge.xyz/v0"

/**
 * Sandbox is its own host, not a path on the live one. The live host answers a sandbox key with
 * `not_allowed`.
 */
export const BRIDGE_SANDBOX_BASE_URL = "https://api.sandbox.bridge.xyz/v0"

export interface BridgeApiOptions {
  apiKey: string
  /** Our Bridge customer id. External accounts for suppliers are filed under it. */
  customerId: string
  baseUrl?: string
  timeoutMs?: number
  fetch?: typeof globalThis.fetch
}

export class BridgeError extends Error {
  constructor(readonly status: number, readonly path: string, body: string) {
    // Bridge echoes submitted fields in its errors, so the body is truncated rather than logged
    // whole: an unbounded bank account number in a log line is the thing to avoid here.
    super(`bridge ${path} answered ${status}: ${body.slice(0, 200)}`)
    this.name = "BridgeError"
  }
}

export class HttpBridgeApi implements BridgeApi {
  private readonly baseUrl: string
  private readonly timeoutMs: number
  private readonly doFetch: typeof globalThis.fetch

  constructor(private readonly options: BridgeApiOptions) {
    this.baseUrl = (options.baseUrl ?? BRIDGE_BASE_URL).replace(/\/$/, "")
    this.timeoutMs = options.timeoutMs ?? 15_000
    this.doFetch = options.fetch ?? globalThis.fetch
  }

  private async request<T>(
    path: string,
    init: RequestInit & { idempotencyKey?: string },
  ): Promise<T> {
    const { idempotencyKey, ...rest } = init
    const res = await this.doFetch(`${this.baseUrl}${path}`, {
      ...rest,
      headers: {
        "Api-Key": this.options.apiKey,
        "Accept": "application/json",
        ...(rest.body ? { "Content-Type": "application/json" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        ...rest.headers,
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!res.ok) throw new BridgeError(res.status, path, await res.text().catch(() => ""))
    return (await res.json()) as T
  }

  async createExternalAccount(
    body: ExternalAccountRequest,
    idempotencyKey: string,
  ): Promise<ExternalAccount> {
    return this.request(
      `/customers/${encodeURIComponent(this.options.customerId)}/external_accounts`,
      {
        method: "POST",
        body: JSON.stringify(body),
        idempotencyKey,
      },
    )
  }

  async createTransfer(body: TransferRequest, idempotencyKey: string): Promise<Transfer> {
    return this.request("/transfers", {
      method: "POST",
      body: JSON.stringify(body),
      idempotencyKey,
    })
  }

  async transfer(id: string): Promise<Transfer> {
    return this.request(`/transfers/${encodeURIComponent(id)}`, { method: "GET" })
  }
}
