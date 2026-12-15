/**
 * Guards: a passkey refusal's Report this issue opens the error modal with the passkey snapshot of
 * the attempt the refusal ended, before any account exists.
 */
import { backupRefused, noPrf } from "@obsidion/passkey-web"
import { classifyEntryFailure } from "@obsidion/wallet-features/flows/onboarding/signInSettle"
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { pageRoot } from "../../support/page"
import { testAnalytics } from "../../support/analytics"
import { testErrors } from "../../support/errors"
import { FakePasskeyCeremony } from "../../support/fakePasskeyCeremony"
import { browserHost } from "../../../src/app/browserHost"
import { browserAuthErrors } from "../../../src/platform/browserPlatform"
import { currentSession } from "../../../src/session/currentSession"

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
const refusal = () => {
  const cause = new DOMException(
    "The operation either timed out or was not allowed.",
    "NotAllowedError",
  )
  return { name: cause.name, words: cause.message, cause } satisfies RouteRefusal
}

describe("a passkey refusal's report", () => {
  it("names the report's error by the card when the cause is a plain object with no text", async () => {
    const plain = {
      name: "CardName",
      words: "Try again.",
      cause: { reason: 7 },
    } satisfies RouteRefusal
    const pending = { name: "InvalidStateError", message: "A request is already pending." }
    const texted = { ...plain, cause: pending } satisfies RouteRefusal
    const reportedAs = async (shown: RouteRefusal) => {
      await act(async () => root.render(<PasskeyRefusal error={shown} onRetry={() => {}} />))
      await act(async () =>
        container.querySelector<HTMLElement>('[data-testid="passkey-report"]')!.click(),
      )
      return testErrors().shown.get().at(-1)?.error?.message
    }

    expect(await reportedAs(plain)).toBe(plain.name)
    expect(await reportedAs(texted)).toBe(pending.message)
  })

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

  it.each([
    ["a closed prompt's", () => new DOMException("closed", "NotAllowedError")],
    ["a passkey without PRF's", () => noPrf()],
  ])("carries %s snapshot of the very attempt the sign-in's sheet shows", async (_case, refuse) => {
    const { tracker } = testAnalytics().passkeys
    const fake = new FakePasskeyCeremony({ onRequest: tracker.requestHook })
    fake.opts.assertOverride = () => {
      throw refuse()
    }
    const thrown = await tracker
      .track({ ceremony: "sign_in", flow: "enter" }, (own) =>
        own(tracker.wrap(fake)).assert({ rpId: "localhost", challenge: new Uint8Array(32) }),
      )
      .catch((e: unknown) => e)
    const platform = {
      ...browserHost(currentSession(), testAnalytics(), testErrors().report),
      authErrors: browserAuthErrors,
    }
    const { refusal } = classifyEntryFailure(platform, thrown, "enter", "alice")
    await act(async () => root.render(<PasskeyRefusal error={refusal!} onRetry={() => {}} />))

    await act(async () =>
      container.querySelector<HTMLElement>('[data-testid="passkey-report"]')!.click(),
    )

    expect(testErrors().shown.get()[0]?.diagnostics?.outcome).toMatchObject({ sameError: true })
  })

  it("counts the sign-up's card for a backup its provider refused as a refusal", async () => {
    const cause = backupRefused("provider", { providerName: "Proton Pass" })
    const card = { code: cause.code, data: cause.data, cause } satisfies RouteRefusal
    await act(async () => root.render(<PasskeyRefusal error={card} onRetry={() => {}} />))

    await act(async () =>
      container.querySelector<HTMLElement>('[data-testid="passkey-report"]')!.click(),
    )

    expect(testErrors().shown.get()[0]?.diagnostics?.outcome).toMatchObject({
      outcome: "refused",
      reason: "provider_not_supported",
    })
  })
})
