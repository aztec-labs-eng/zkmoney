import { vi } from "vitest"
import { browserHost } from "../../src/app/browserHost"
import { createWalletPasskeys } from "../../src/lib/passkeyTelemetry"
import { currentSession } from "../../src/session/currentSession"
import { testAnalytics } from "./analytics"
import { testErrors } from "./errors"

export async function pageWithPlatformAuthenticator(userAgent: string, answer: boolean) {
  const touch = /iPhone|iPad|Android/.test(userAgent)
  vi.stubGlobal("navigator", { userAgent, maxTouchPoints: touch ? 5 : 0 })
  vi.stubGlobal("PublicKeyCredential", {
    isUserVerifyingPlatformAuthenticatorAvailable: () => Promise.resolve(answer),
  })
  const analytics = { ...testAnalytics(), passkeys: createWalletPasskeys(() => {}) }
  const host = browserHost(currentSession(), analytics, testErrors().report)
  await new Promise((resolve) => setTimeout(resolve, 0))
  return host
}
