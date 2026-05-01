/**
 * Fetch with an AbortController timeout. On abort, `fetch` rejects and the
 * caller can handle it like any other transient network failure.
 */
export function fetchWithTimeout(
  input: string,
  timeoutMs: number,
  init: RequestInit = {},
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return fetch(input, { ...init, signal: controller.signal }).finally(() => {
    clearTimeout(timer)
  })
}
