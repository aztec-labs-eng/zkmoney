/**
 * The Gmail REST v1 client: one instance per tenant, because the access token, the quota and the
 * backoff state are all per-user.
 *
 * Every dependency is injected — token provider, fetch, clock, sleep, randomness. That is what
 * lets the retry and quota behaviour be tested without a network or a wall clock, and it is why
 * this file imports nothing from src/auth: the composition root resolves `getAccessToken` and
 * hands it in.
 */

import { decodeBase64Url } from "./base64url.js"
import { DEFAULT_BACKOFF, backoffDelayMs, type BackoffPolicy } from "./backoff.js"
import { GmailApiError, HistoryExpiredError, gmailErrorFrom } from "./errors.js"
import { QUOTA_UNITS, RateBudget } from "./rateBudget.js"
import type {
  GmailHistoryResponse,
  GmailHistoryType,
  GmailListMessagesResponse,
  GmailMessage,
  GmailMessageRef,
  GmailProfile,
  RawMessage,
} from "./types.js"

const GMAIL_BASE_URL = "https://gmail.googleapis.com"
/** `messages.list` refuses more. */
const MAX_PAGE_SIZE = 500

export type GetAccessToken = (tenantId: string) => Promise<string>

export type GmailClientEvent =
  | {
      event: "gmail.retry"
      tenantId: string
      method: string
      status: number
      reason?: string
      attempt: number
      delayMs: number
    }
  | {
      event: "gmail.giveup"
      tenantId: string
      method: string
      status: number
      reason?: string
      attempts: number
    }
  | { event: "gmail.reauth"; tenantId: string; method: string }

export interface GmailClientOptions {
  tenantId: string
  getAccessToken: GetAccessToken
  budget?: RateBudget
  backoff?: BackoffPolicy
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  random?: () => number
  now?: () => number
  baseUrl?: string
  /** Gmail's own alias for the authorised mailbox. A real address works too. */
  userId?: string
  onEvent?: (event: GmailClientEvent) => void
}

export interface ListCandidatesParams {
  query: string
  maxMessages: number
  maxPages: number
  labelIds?: string[]
  includeSpamTrash?: boolean
}

export interface ListCandidatesResult {
  refs: GmailMessageRef[]
  /** More matched than the bounds allowed. The caller must not treat the walk as complete. */
  truncated: boolean
  resultSizeEstimate?: number
}

export interface HistorySinceParams {
  startHistoryId: string
  /** Server-side narrowing. `history.list` takes no query, so a label is the only filter it has. */
  labelId?: string
  maxPages: number
  maxMessages: number
}

export interface HistorySinceResult {
  /** Messages present in the window after adds and removals are folded, in arrival order. */
  added: GmailMessage[]
  /** The mailbox's current cursor. Safe to store only when `truncated` is false. */
  historyId: string
  truncated: boolean
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export class GmailClient {
  private readonly tenantId: string
  private readonly getAccessToken: GetAccessToken
  private readonly budget: RateBudget
  private readonly backoff: BackoffPolicy
  private readonly fetchImpl: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly random: () => number
  private readonly now: () => number
  private readonly baseUrl: string
  private readonly userId: string
  private readonly onEvent: (event: GmailClientEvent) => void

  constructor(options: GmailClientOptions) {
    this.tenantId = options.tenantId
    this.getAccessToken = options.getAccessToken
    this.budget = options.budget ?? new RateBudget()
    this.backoff = options.backoff ?? DEFAULT_BACKOFF
    this.fetchImpl = options.fetchImpl ?? fetch
    this.sleep = options.sleep ?? defaultSleep
    this.random = options.random ?? Math.random
    this.now = options.now ?? Date.now
    this.baseUrl = options.baseUrl ?? GMAIL_BASE_URL
    this.userId = options.userId ?? "me"
    this.onEvent = options.onEvent ?? (() => {})
  }

  get throttledMs(): number {
    return this.budget.throttledMs
  }

  private url(path: string, params: URLSearchParams): string {
    const query = params.toString()
    return `${this.baseUrl}/gmail/v1/users/${encodeURIComponent(this.userId)}${path}${
      query ? `?${query}` : ""
    }`
  }

  /**
   * One Gmail call, with the quota debited before the request and the backoff applied after it.
   *
   * `notFoundThrows` exists for `history.list`, where 404 is a documented cursor expiry rather than
   * a missing resource — the caller needs it as its own type, not as a generic failure.
   */
  private async request<T>(
    method: string,
    path: string,
    params: URLSearchParams,
    units: number,
  ): Promise<T> {
    let reauthed = false

    for (let attempt = 1; ; attempt++) {
      await this.budget.spend(units)
      const token = await this.getAccessToken(this.tenantId)

      let response: Response
      try {
        response = await this.fetchImpl(this.url(path, params), {
          method: "GET",
          headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        })
      } catch (cause) {
        // A transport failure has no status to classify, so it takes the same schedule as a 503.
        const delayMs = backoffDelayMs(this.backoff, attempt, undefined, this.random)
        if (delayMs === null) throw cause
        this.onEvent({
          event: "gmail.retry",
          tenantId: this.tenantId,
          method,
          status: 0,
          attempt,
          delayMs,
        })
        await this.sleep(delayMs)
        continue
      }

      if (response.ok) return (await response.json()) as T

      const bodyText = await response.text()
      const error = gmailErrorFrom(response.status, bodyText, response.headers, method, this.now())

      // The token can lapse mid-scan, and the provider caches. One retry gives it a chance to have
      // refreshed; a second would just be a slower way to fail an unauthorised grant.
      if (error.status === 401 && !reauthed) {
        reauthed = true
        this.onEvent({ event: "gmail.reauth", tenantId: this.tenantId, method })
        continue
      }

      if (!error.retryable) throw error

      const delayMs = backoffDelayMs(this.backoff, attempt, error.detail.retryAfterSec, this.random)
      if (delayMs === null) {
        this.onEvent({
          event: "gmail.giveup",
          tenantId: this.tenantId,
          method,
          status: error.status,
          reason: error.detail.reason,
          attempts: attempt,
        })
        throw error
      }

      this.onEvent({
        event: "gmail.retry",
        tenantId: this.tenantId,
        method,
        status: error.status,
        reason: error.detail.reason,
        attempt,
        delayMs,
      })

      if (error.rateLimited) {
        // A quota refusal is the server's verdict on the whole tenant, so the wait goes on the
        // budget and every later call serves it too. Sleeping here as well would charge this call
        // the delay twice.
        this.budget.penalise(delayMs)
      } else {
        await this.sleep(delayMs)
      }
    }
  }

  async getProfile(): Promise<GmailProfile> {
    return this.request<GmailProfile>(
      "getProfile",
      "/profile",
      new URLSearchParams(),
      QUOTA_UNITS.getProfile,
    )
  }

  async listMessages(params: {
    query?: string
    pageToken?: string
    maxResults?: number
    labelIds?: string[]
    includeSpamTrash?: boolean
  }): Promise<GmailListMessagesResponse> {
    const search = new URLSearchParams()
    if (params.query) search.set("q", params.query)
    if (params.pageToken) search.set("pageToken", params.pageToken)
    if (params.maxResults !== undefined) {
      search.set("maxResults", String(Math.min(params.maxResults, MAX_PAGE_SIZE)))
    }
    if (params.includeSpamTrash) search.set("includeSpamTrash", "true")
    for (const labelId of params.labelIds ?? []) search.append("labelIds", labelId)

    return this.request<GmailListMessagesResponse>(
      "messages.list",
      "/messages",
      search,
      QUOTA_UNITS.messagesList,
    )
  }

  /**
   * The full-scan candidate walk, bounded on both axes. A business mailbox has more history than
   * any one cycle should read, so hitting either bound is normal and is reported rather than
   * treated as an error.
   */
  async listCandidates(params: ListCandidatesParams): Promise<ListCandidatesResult> {
    const refs: GmailMessageRef[] = []
    const seen = new Set<string>()
    let pageToken: string | undefined
    let resultSizeEstimate: number | undefined
    let truncated = false

    for (let page = 0; page < params.maxPages; page++) {
      const response = await this.listMessages({
        query: params.query,
        pageToken,
        maxResults: Math.min(MAX_PAGE_SIZE, params.maxMessages - refs.length),
        labelIds: params.labelIds,
        includeSpamTrash: params.includeSpamTrash,
      })
      resultSizeEstimate ??= response.resultSizeEstimate

      for (const ref of response.messages ?? []) {
        // A message can repeat across pages when the mailbox changes mid-walk.
        if (seen.has(ref.id)) continue
        seen.add(ref.id)
        refs.push(ref)
      }

      pageToken = response.nextPageToken
      if (!pageToken) break
      if (refs.length >= params.maxMessages) {
        truncated = true
        break
      }
      if (page === params.maxPages - 1) truncated = true
    }

    return { refs, truncated, resultSizeEstimate }
  }

  /**
   * Folds the history window into the set of messages that are present at the end of it.
   *
   * Records arrive in order and are applied in order: a message added and then deleted inside one
   * window must not be fetched, and one that gained the watched label after arrival must be. This
   * is why the fold exists rather than a plain concat of `messagesAdded`.
   */
  async historySince(params: HistorySinceParams): Promise<HistorySinceResult> {
    const historyTypes: GmailHistoryType[] = ["messageAdded", "messageDeleted"]
    if (params.labelId) historyTypes.push("labelAdded", "labelRemoved")

    const present = new Map<string, GmailMessage>()
    let pageToken: string | undefined
    let historyId = params.startHistoryId
    let truncated = false

    for (let page = 0; page < params.maxPages; page++) {
      const search = new URLSearchParams({ startHistoryId: params.startHistoryId })
      if (pageToken) search.set("pageToken", pageToken)
      if (params.labelId) search.set("labelId", params.labelId)
      for (const type of historyTypes) search.append("historyTypes", type)

      let response: GmailHistoryResponse
      try {
        response = await this.request<GmailHistoryResponse>(
          "history.list",
          "/history",
          search,
          QUOTA_UNITS.historyList,
        )
      } catch (error) {
        if (error instanceof GmailApiError && error.status === 404) {
          throw new HistoryExpiredError(params.startHistoryId)
        }
        throw error
      }

      historyId = response.historyId ?? historyId

      for (const record of response.history ?? []) {
        for (const added of record.messagesAdded ?? []) present.set(added.message.id, added.message)
        for (const removed of record.messagesDeleted ?? []) present.delete(removed.message.id)
        if (!params.labelId) continue
        for (const labelled of record.labelsAdded ?? []) {
          if (labelled.labelIds?.includes(params.labelId))
            present.set(labelled.message.id, labelled.message)
        }
        for (const unlabelled of record.labelsRemoved ?? []) {
          if (unlabelled.labelIds?.includes(params.labelId)) present.delete(unlabelled.message.id)
        }
      }

      pageToken = response.nextPageToken
      if (!pageToken) break
      if (present.size >= params.maxMessages) {
        truncated = true
        break
      }
      if (page === params.maxPages - 1) truncated = true
    }

    return { added: [...present.values()], historyId, truncated }
  }

  /** The whole message as bytes. `format=RAW` is the only format DKIM verification can use. */
  async getRawMessage(id: string): Promise<RawMessage> {
    const message = await this.request<GmailMessage>(
      "messages.get",
      `/messages/${encodeURIComponent(id)}`,
      new URLSearchParams({ format: "RAW" }),
      QUOTA_UNITS.messagesGet,
    )
    if (!message.raw) throw new Error(`gmail message ${id} returned no raw body`)

    return {
      id: message.id,
      threadId: message.threadId ?? null,
      historyId: message.historyId,
      internalDate: message.internalDate,
      labelIds: message.labelIds ?? [],
      sizeEstimate: message.sizeEstimate,
      raw: decodeBase64Url(message.raw),
    }
  }
}
