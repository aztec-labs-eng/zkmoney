const SENSITIVE_ERROR_TEXT =
  /(?:https?:\/\/|wss?:\/\/|0x[a-f0-9]{40,}|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\bbearer\s+|authorization|api[_-]?key|secret|paylink|\/invite\/|[?&](?:token|code|key|address|handle)=|\B@[a-z0-9_]{3,})/i

function errorMessage(event: ErrorEvent | PromiseRejectionEvent): string {
  if ("reason" in event) {
    if (event.reason instanceof Error) return event.reason.message
    return typeof event.reason === "string" ? event.reason : ""
  }
  return event.error instanceof Error ? event.error.message : event.message
}

function sourceFileIsSafe(filename: string, origin: string): boolean {
  if (!filename) return true
  try {
    const url = new URL(filename)
    return (
      url.origin === origin &&
      url.search === "" &&
      url.hash === "" &&
      /^\/assets\/[a-z0-9._-]+\.(?:js|mjs)$/i.test(url.pathname)
    )
  } catch {
    return false
  }
}

export function shouldIgnoreWalletRumError(
  event: ErrorEvent | PromiseRejectionEvent,
  origin = globalThis.location?.origin ?? "http://localhost",
): boolean {
  if (SENSITIVE_ERROR_TEXT.test(errorMessage(event))) return true
  return "filename" in event && !sourceFileIsSafe(event.filename, origin)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function walletRumHttpAllowlist(
  origin = globalThis.location?.origin ?? "http://localhost",
): RegExp[] {
  return [
    new RegExp(`^${escapeRegExp(origin)}\/svc\/usage\/(?:events|feedback|error-reports)$`),
  ]
}

export function walletRumPage(pathname: string): string {
  if (pathname === "/") return "wallet.home"
  if (pathname === "/activity") return "wallet.activity"
  if (pathname === "/settings") return "wallet.settings"
  if (pathname === "/receive") return "wallet.receive"
  if (pathname === "/contacts") return "wallet.contacts"
  if (/^\/contacts\/[^/]+\/send$/.test(pathname)) return "wallet.contact_send"
  if (/^\/contacts\/[^/]+$/.test(pathname)) return "wallet.contact"
  if (pathname === "/connect") return "wallet.connect"
  if (pathname === "/links/new") return "wallet.link_create"
  if (pathname === "/requests/new") return "wallet.request_create"
  if (pathname === "/request") return "wallet.request"
  if (pathname === "/deposit") return "wallet.deposit"
  if (pathname === "/send") return "wallet.send"
  if (pathname === "/withdraw") return "wallet.withdraw"
  if (pathname === "/link") return "wallet.link"
  if (pathname === "/enter") return "wallet.enter"
  if (/^\/claim(?:\/[^/]+)?$/.test(pathname)) return "wallet.claim"
  return "wallet.unknown"
}

export function safeWalletRumError(error: unknown): error is Error {
  return error instanceof Error && !SENSITIVE_ERROR_TEXT.test(error.message)
}
