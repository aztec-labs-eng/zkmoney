/** Chrome web-page adapter for the installed invoice extension's capability API. */
interface ExtensionRuntime {
  lastError?: { message?: string }
  sendMessage(id: string, message: unknown, reply: (result?: { value?: unknown; error?: string }) => void): void
}

export function extensionHandoff<T>(
  ref: { origin: string; id: string; token: string },
  type: string,
  sent?: { txHash: string; escrowAddress: string },
): Promise<T> {
  const match = /^chrome-extension:\/\/([a-p]{32})$/.exec(ref.origin)
  const runtime = (globalThis as { chrome?: { runtime?: ExtensionRuntime } }).chrome?.runtime
  if (!match || !runtime?.sendMessage)
    return Promise.reject(
      new Error(
        "Open this link in the Chrome profile with the invoice extension installed, and reload the extension if it was updated.",
      ),
    )
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("The invoice extension did not respond. Reload it and reopen the payment link.")),
      15_000,
    )
    try {
      runtime.sendMessage(match[1]!, { type, id: ref.id, token: ref.token, ...sent }, (response) => {
        clearTimeout(timeout)
        const error = runtime.lastError?.message ?? response?.error
        if (error || !response || !("value" in response))
          reject(new Error(error ?? "The invoice extension returned no proof package"))
        else resolve(response.value as T)
      })
    } catch (error) {
      clearTimeout(timeout)
      reject(error)
    }
  })
}
