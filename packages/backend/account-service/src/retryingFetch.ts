/**
 * A `fetch`-shaped wrapper that retries transport failures and nothing else.
 * The attempt covers the BODY, not just the headers. Native `fetch` resolves once headers arrive and
 * the profile client reads the body separately, so a stalled body would otherwise escape both the
 * timeout and the retry. Buffering under the attempt's own signal is what makes the timeout real.
 */

const MAX_ATTEMPTS = 3
const BASE_DELAY_MS = 250
const ATTEMPT_TIMEOUT_MS = 5_000
const MAX_RETRY_AFTER_MS = 5_000

const isRetryableStatus = (status: number) => status === 429 || (status >= 500 && status <= 599)

const BODYLESS_STATUSES = new Set([204, 205, 304])

export interface RetryingFetchOptions {
  fetchImpl?: typeof fetch
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"))
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error("aborted"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })

/**
 * Delta-seconds only. An HTTP-date, a non-numeric value, a negative one, or one over the cap all
 * return undefined so the caller falls back to its own backoff — clamping a hostile or malformed
 * header would silently produce a wait this policy never chose.
 */
function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined
  if (!/^\d+$/.test(header.trim())) return undefined
  const ms = Number(header.trim()) * 1000
  if (!Number.isSafeInteger(ms) || ms > MAX_RETRY_AFTER_MS) return undefined
  return ms
}

async function bufferResponse(response: Response): Promise<Response> {
  const init = {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  }
  // 204/205/304 forbid a body, and `arrayBuffer()` yields a zero-length one rather than null — so
  // reconstructing them from the buffer throws a TypeError the retry loop would read as a network
  // failure and retry to exhaustion.
  if (BODYLESS_STATUSES.has(response.status)) {
    await response.body?.cancel()
    return new Response(null, init)
  }
  return new Response(await response.arrayBuffer(), init)
}

export function createRetryingFetch(options: RetryingFetchOptions = {}): typeof fetch {
  const fetchImpl = options.fetchImpl ?? fetch
  const sleep = options.sleep ?? defaultSleep

  return async function retryingFetch(input: RequestInfo | URL, init?: RequestInit) {
    const callerSignal = init?.signal
    let lastError: unknown

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      // The caller's own deadline still governs. Overwriting init.signal with only the per-attempt
      // timer would let three attempts plus their backoff outlive a caller's shorter timeout and
      // hand back a response it has already given up on.
      if (callerSignal?.aborted) throw callerSignal.reason ?? new Error("aborted")
      const controller = new AbortController()
      const onCallerAbort = () => controller.abort(callerSignal?.reason)
      callerSignal?.addEventListener("abort", onCallerAbort, { once: true })
      const timer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS)
      let waitMs = BASE_DELAY_MS * 2 ** (attempt - 1)

      try {
        const response = await fetchImpl(input, { ...init, signal: controller.signal })

        if (!isRetryableStatus(response.status) || attempt === MAX_ATTEMPTS) {
          return await bufferResponse(response)
        }

        await response.body?.cancel()
        waitMs = retryAfterMs(response.headers.get("retry-after")) ?? waitMs
      } catch (e) {
        lastError = e
        if (attempt === MAX_ATTEMPTS) throw lastError
      } finally {
        clearTimeout(timer)
        callerSignal?.removeEventListener("abort", onCallerAbort)
      }

      await sleep(waitMs, callerSignal ?? undefined)
    }

    throw lastError
  }
}
