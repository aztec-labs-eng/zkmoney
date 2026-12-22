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
