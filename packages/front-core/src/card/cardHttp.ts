/** A refusal or failure from a Card System service, as the wallet shows it. */
export class CardServiceError extends Error {
  override readonly name = "CardServiceError"
  constructor(
    /** The HTTP status; 0 when the service was unreachable. */
    readonly status: number,
    /** The service's error code, such as `invalid_session`; `unreachable` when there was no answer. */
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface CardHttpDeps {
  baseUrl: string
  /** The session token of the Card API and the Co-signer: read at each call. */
  token?: () => string | undefined
  fetch?: typeof fetch
}

/** One JSON request to a Card System service. A non-2xx answer throws `CardServiceError` with its code. */
export async function cardRequest<T>(
  deps: CardHttpDeps,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" }
  if (body !== undefined) headers["content-type"] = "application/json"
  const token = deps.token?.()
  if (token) headers.authorization = `Bearer ${token}`
  let response: Response
  try {
    response = await (deps.fetch ?? fetch)(`${deps.baseUrl.replace(/\/$/, "")}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch (error) {
    throw new CardServiceError(
      0,
      "unreachable",
      `The card service is not reachable: ${String(error)}`,
    )
  }
  const text = await response.text()
  let parsed: unknown
  try {
    parsed = text ? JSON.parse(text) : undefined
  } catch {
    throw new CardServiceError(
      response.status,
      "bad_response",
      `The card service sent a body that is not JSON (HTTP ${response.status})`,
    )
  }
  if (!response.ok) {
    // The services send `{ error: "text", code: "code" }`.
    const body = (parsed ?? {}) as { error?: unknown; code?: unknown }
    const message = typeof body.error === "string" ? body.error : `HTTP ${response.status}`
    const code = typeof body.code === "string" ? body.code : "error"
    throw new CardServiceError(response.status, code, message)
  }
  return parsed as T
}
