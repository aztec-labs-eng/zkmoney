/**
 * Guards: a passkey refusal's Report this issue opens the error modal with the passkey snapshot of
 * the attempt the refusal ended, before any account exists.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { pageRoot } from "../../support/page"
import { testAnalytics } from "../../support/analytics"
import { testErrors } from "../../support/errors"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const { PasskeyRefusal } = await import("../../../src/ui/identity/PasskeyRefusal")
type RouteRefusal = import("../../../src/ui/identity/PasskeyRefusal").RouteRefusal

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  while (testErrors().shown.get().length) testErrors().dismiss()
})

/** A refusal before the account exists: the browser closed the prompt on a first creation. */
const refusal = (): RouteRefusal => {
  const cause = new DOMException(
    "The operation either timed out or was not allowed.",
    "NotAllowedError",
  )
  return { name: cause.name, message: cause.message, cause }
}

describe("a passkey refusal's report", () => {
  it("opens the error modal with the snapshot of the attempt the refusal ended", async () => {
    const shown = refusal()
    await act(async () => root.render(<PasskeyRefusal error={shown} onRetry={() => {}} />))

    await act(async () =>
      container.querySelector<HTMLElement>('[data-testid="passkey-report"]')!.click(),
    )

    const [payload] = testErrors().shown.get()
    const snapshot = testAnalytics().passkeys.tracker.diagnostics(shown)
    expect(payload).toMatchObject({
      title: `Passkey refused: ${shown.name}`,
      context: "passkey",
      showReport: true,
      diagnostics: {
        reference: snapshot.reference,
        outcome: { error: { name: "NotAllowedError" } },
      },
    })
  })
})
