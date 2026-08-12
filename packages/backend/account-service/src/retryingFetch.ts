/**
 * A `fetch`-shaped wrapper that retries transport failures and nothing else.
 *
 * It sits BELOW error classification on purpose. `fetchConfigProfile` flattens network errors and
 * every non-404 status into one `HTTP_ERROR` without keeping the status, so retry cannot be driven
 * off its typed errors — but it accepts a `fetchImpl`, and so does the manifest loader. One wrapper
 * injected into both sees raw responses and raw network errors, which is the only level where
 * "retry the network, fail fast on a bad document" is expressible. Callers parse above it, so a
 * schema violation is thrown after the wrapper has returned and is never retried.
 *
 * The attempt covers the BODY, not just the headers. Native `fetch` resolves once headers arrive and
 * the profile client reads the body separately, so a stalled body would otherwise escape both the
 * timeout and the retry. Buffering under the attempt's own signal is what makes the timeout real.
 */

const MAX_ATTEMPTS = 3
const BASE_DELAY_MS = 250
const ATTEMPT_TIMEOUT_MS = 5_000
/** Cap on an honoured `Retry-After`: a server advertising 3600 must not hang a container start. */
const MAX_RETRY_AFTER_MS = 5_000

/** 429 plus any 5xx. Enumerating individual codes silently excluded 501/505/507/599. */
const isRetryableStatus = (status: number) => status === 429 || (status >= 500 && status <= 599)

/** The Response constructor rejects a body on these, including a zero-length one. */
const BODYLESS_STATUSES = new Set([204, 205, 304])

export interface RetryingFetchOptions {
  fetchImpl?: typeof fetch
  /** Injectable for tests; defaults to a real, abortable timer. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/** Abortable: a caller that gives up mid-backoff should not wait out the remaining delay. */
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

/** Buffer the whole body under the attempt signal, then hand back an equivalent Response. */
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

        // A retryable status on the last attempt is still the caller's answer, so it is buffered and
        // returned like any other — only a response we are about to abandon gets its body cancelled.
        if (!isRetryableStatus(response.status) || attempt === MAX_ATTEMPTS) {
          return await bufferResponse(response)
        }

        // Release the connection rather than leaking it into the next attempt.
        await response.body?.cancel()
        waitMs = retryAfterMs(response.headers.get("retry-after")) ?? waitMs
      } catch (e) {
        // Network failure, or the attempt timeout firing mid-request or mid-body.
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
