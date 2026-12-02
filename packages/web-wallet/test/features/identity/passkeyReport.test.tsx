/**
 * Guards: a passkey refusal offers Copy details and Send report before any account exists, and both
 * carry the same snapshot reference the sheet then shows.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { pageRoot } from "../../support/page"
import { testAnalytics } from "../../support/analytics"
import { passkeyDiagnosticsText } from "@obsidion/passkey-web"

// Before the report's endpoint is read.
vi.hoisted(() => vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.zk.test"))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const { PasskeyRefusal } = await import("../../../src/ui/identity/PasskeyRefusal")
type RouteRefusal = import("../../../src/ui/identity/PasskeyRefusal").RouteRefusal

let container: HTMLDivElement
let root: Root
const copied: string[] = []
const bodies: Record<string, unknown>[] = []
beforeEach(() => {
  copied.length = 0
  bodies.length = 0
  Object.assign(navigator, {
    clipboard: { writeText: async (text: string) => void copied.push(text) },
  })
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>)
      return new Response(null, { status: 204 })
    }),
  )
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)

/** A refusal before the account exists: the browser closed the prompt on a first creation. */
const refusal = (): RouteRefusal => {
  const cause = new DOMException(
    "The operation either timed out or was not allowed.",
    "NotAllowedError",
  )
  return { name: cause.name, message: cause.message, cause }
}

describe("a passkey refusal's report actions", () => {
  it("copy the snapshot and send it under the reference the sheet shows, with no account and no analytics answer", async () => {
    const shownRefusal = refusal()
    await act(async () => root.render(<PasskeyRefusal error={shownRefusal} onRetry={() => {}} />))
    expect(byTestId("passkey-report-reference")).toBeNull()

    await act(async () => byTestId("passkey-copy-details")!.click())
    const shown = byTestId("passkey-report-reference")!.textContent!
    const reference = /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/.exec(shown)![0]
    const snapshot = testAnalytics().passkeys.tracker.diagnostics(shownRefusal)
    expect(snapshot.reference).toBe(reference)
    expect(snapshot.outcome.error).toMatchObject({ name: "NotAllowedError" })
    // Copied at once: the capability reads had not answered yet, so the text says pending.
    const pending = { state: "pending" } as const
    expect(copied).toEqual([
      passkeyDiagnosticsText({
        ...snapshot,
        capabilities: { clientCapabilities: pending, platformAuthenticator: pending },
      }),
    ])

    await act(async () => byTestId("passkey-send-report")!.click())
    // The report reads its frames before it posts.
    await vi.waitFor(() => expect(bodies).toHaveLength(1))
    await act(async () => {})
    const [body] = bodies
    expect(body!.diagnostics).toMatchObject({
      version: 1,
      reference,
      outcome: { error: { name: "NotAllowedError" } },
    })
    expect(body!.session_id).toBe(testAnalytics().usage.reportId())
    expect((byTestId("passkey-send-report") as HTMLButtonElement).disabled).toBe(true)
    expect(byTestId("passkey-report-failed")).toBeNull()
  })

  it("says the report didn't send, and keeps Send report open", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 502 })),
    )
    await act(async () => root.render(<PasskeyRefusal error={refusal()} onRetry={() => {}} />))

    await act(async () => byTestId("passkey-send-report")!.click())

    await vi.waitFor(() => expect(byTestId("passkey-report-failed")).not.toBeNull())
    expect((byTestId("passkey-send-report") as HTMLButtonElement).disabled).toBe(false)
  })
})
