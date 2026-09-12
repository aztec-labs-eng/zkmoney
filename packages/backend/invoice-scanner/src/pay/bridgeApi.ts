/**
 * Bridge over HTTP. The only place in the service that holds the API key.
 *
 * External accounts are created under our own customer, because the supplier is a third party who
 * never signs up: `POST /v0/customers/{id}/external_accounts`. Transfers are top level.
 *
 * Every mutating call carries an `Idempotency-Key` the caller picks fresh, because Bridge refuses
 * a key it has held for 24h. A transfer here is a deposit address awaiting funds, not money
 * leaving: nothing is paid until the escrow funds it, and paying an invoice twice is what
 * `InvoiceNullifiers` refuses, not this key.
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

/** Bridge's own maximum page, and enough pages for more suppliers than a tenant will ever file. */
const ACCOUNT_PAGE_SIZE = 100
const MAX_ACCOUNT_PAGES = 20

export interface BridgeApiOptions {
  apiKey: string
  /** Our Bridge customer id. External accounts for suppliers are filed under it. */
  customerId: string
  baseUrl?: string
  timeoutMs?: number
  fetch?: typeof globalThis.fetch
  /** Print each request and answer, minus the key. For an operator watching a payout land. */
  logRequests?: boolean
}

/** Bridge's JSON error body, the parts a caller can act on. */
interface BridgeErrorBody {
  code?: string
  message?: string
  /** `endorsement_requirements_not_met`: what the customer still owes, each with Bridge's own link. */
  requirements?: Record<string, string>
  /** `invalid_parameters`: each refused key, with Bridge's reason. */
  source?: { key?: Record<string, string> }
}

const strings = (value: unknown): Record<string, string> =>
  Object.fromEntries(
    Object.entries(value && typeof value === "object" ? value : {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  )

function parseErrorBody(body: string): BridgeErrorBody | null {
  try {
    const parsed = JSON.parse(body) as unknown
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as BridgeErrorBody).code !== "string"
    ) {
      return null
    }
    return parsed as BridgeErrorBody
  } catch {
    return null
  }
}

export class BridgeError extends Error {
  /** Bridge's error code, when the body carried one. */
  readonly code: string | null
  /** Bridge's own sentence about it. */
  readonly detail: string | null
  /** Requirement key to the link Bridge offers for it. Empty unless the customer's standing is what refused. */
  readonly requirements: Record<string, string>
  /** Refused request key to Bridge's reason. Empty unless the request itself was refused. */
  readonly parameters: Record<string, string>

  constructor(readonly status: number, readonly path: string, body: string) {
    const parsed = parseErrorBody(body)
    // Bridge echoes submitted fields in its errors, so a body it did not describe by code is
    // truncated rather than logged whole: an unbounded bank account number in a log line is the
    // thing to avoid here. A coded body is summarised from its keys, never its values.
    super(`bridge ${path} answered ${status}: ${parsed ? describe(parsed) : body.slice(0, 200)}`)
    this.name = "BridgeError"
    this.code = parsed?.code ?? null
    this.detail = parsed?.message ?? null
    this.requirements = strings(parsed?.requirements)
    this.parameters = strings(parsed?.source?.key)
  }
}

function describe(body: BridgeErrorBody): string {
  const parts = [[body.code, body.message].filter(Boolean).join(": ")]
  const requirements = Object.keys(strings(body.requirements))
  if (requirements.length) parts.push(`requires ${requirements.join(", ")}`)
  for (const [key, why] of Object.entries(strings(body.source?.key))) parts.push(`${key}: ${why}`)
  return parts.join("; ")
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
    if (this.options.logRequests) {
      console.info(`[bridge] ${rest.method ?? "GET"} ${path} ${rest.body ?? ""} -> ${res.status}`)
    }
    if (!res.ok) throw new BridgeError(res.status, path, await res.text().catch(() => ""))
    const answer = (await res.json()) as T
    if (this.options.logRequests)
      console.info(`[bridge] ${path} answered ${JSON.stringify(answer)}`)
    return answer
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

  async externalAccount(id: string): Promise<ExternalAccount> {
    return this.request(
      `/customers/${encodeURIComponent(
        this.options.customerId,
      )}/external_accounts/${encodeURIComponent(id)}`,
      { method: "GET" },
    )
  }

  async reactivateExternalAccount(id: string, idempotencyKey: string): Promise<ExternalAccount> {
    return this.request(
      `/customers/${encodeURIComponent(
        this.options.customerId,
      )}/external_accounts/${encodeURIComponent(id)}/reactivate`,
      { method: "POST", idempotencyKey },
    )
  }

  /**
   * Every account Bridge holds for the customer. The list is paged, and an account beyond the
   * first page is indistinguishable from one that does not exist to a caller matching over it,
   * so every page is read.
   */
  async externalAccounts(): Promise<ExternalAccount[]> {
    const path = `/customers/${encodeURIComponent(this.options.customerId)}/external_accounts`
    const all: ExternalAccount[] = []
    let after: string | undefined
    for (let read = 0; read < MAX_ACCOUNT_PAGES; read++) {
      const query = new URLSearchParams({ limit: `${ACCOUNT_PAGE_SIZE}` })
      if (after) query.set("starting_after", after)
      const answer = await this.request<ExternalAccount[] | { data?: ExternalAccount[] }>(
        `${path}?${query}`,
        { method: "GET" },
      )
      const page = Array.isArray(answer) ? answer : answer.data ?? []
      all.push(...page)
      after = page.length === ACCOUNT_PAGE_SIZE ? page[page.length - 1]?.id : undefined
      if (!after) break
    }
    return all
  }
}
