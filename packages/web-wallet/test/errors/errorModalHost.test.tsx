/**
 * A queued error report keeps the passkey provider from when it was raised, and a passkey sheet's
 * snapshot travels in its Copy and Report with none of the ceremony's secrets (privacy). A failure's
 * text travels in its Copy and Report too, and never shows on the sheet. Copy reads Copied until
 * the beat ends on the page's clock.
 */
import { APPLE_ICLOUD_AAGUID, ONEPASSWORD_AAGUID } from "@obsidion/core/constants"
import { noPrf, passkeyDiagnosticsText, type PasskeyEnvironment } from "@obsidion/passkey-web"
import { Network } from "@obsidion/core/constants"
import { memoryStore } from "@obsidion/front-core/headless"
import { reportIncludesPasskey } from "@obsidion/wallet-features/errorCatalog.copy"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FakePasskeyCeremony } from "../support/fakePasskeyCeremony"

vi.mock("../../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.hoisted(() => vi.stubEnv("VITE_ZKMONEY_API_URL", "http://api.test"))
// The DS button drags in liquid-glass optics that jsdom can't render; the test is about behavior.
vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick?: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick}>
      {ariaLabel}
    </button>
  ),
}))

describe("the device a report says it came from", () => {
  const CREATE = {
    rpId: "localhost",
    rpName: "test",
    userName: "@alice",
    prfFirstSalt: new Uint8Array(32),
  }

  let container: HTMLDivElement
  let root: Root
  let raise: (title: string) => void
  let report: import("../../src/errors/errorModal").ErrorModal["report"]
  /** What an earlier visit recorded. */
  let earlier: PasskeyEnvironment | null = null
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: true } as Response))
  /** The page's clock: the Copied beat ends on its seconds. */
  const seconds = memoryStore(0)
  const clock = { now: () => seconds.get(), seconds: seconds.readonly }

  beforeEach(() => {
    seconds.set(0)
    vi.stubGlobal("fetch", fetchMock)
    container = document.createElement("div")
    document.body.appendChild(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    fetchMock.mockClear()
    vi.unstubAllGlobals()
    earlier = null
  })

  /** A fresh page load: its own tracker and modal, over an iCloud Keychain authenticator. */
  async function load() {
    vi.resetModules()
    const { AnalyticsContext, createAnalytics } = await import("../../src/lib/analytics")
    const { createDemoMode, DemoModeContext } = await import("../../src/dev/demoFlag")
    const { captureLanding } = await import("../../src/lib/trafficSource")
    const demo = createDemoMode()
    const analytics = createAnalytics(captureLanding(Date.now()), demo)
    const { tracker: passkeyTelemetry, bindEnvironment } = analytics.passkeys
    bindEnvironment(() => earlier)
    const { createErrorModal, ErrorModalContext } = await import("../../src/errors/errorModal")
    const errors = createErrorModal(passkeyTelemetry)
    const { ErrorModalHost: Host } = await import("../../src/errors/ErrorModalHost")
    root = (await import("../support/uiRoot")).uiRoot(container)
    act(() =>
      root.render(
        <DemoModeContext.Provider value={demo}>
          <AnalyticsContext.Provider value={analytics}>
            <ErrorModalContext.Provider value={errors}>
              <Host network={Network.SANDBOX} clock={clock} />
            </ErrorModalContext.Provider>
          </AnalyticsContext.Provider>
        </DemoModeContext.Provider>,
      ),
    )
    raise = (title) => act(() => errors.report(new Error("failed"), title))
    report = errors.report
    const fake = new FakePasskeyCeremony({
      aaguid: APPLE_ICLOUD_AAGUID,
      onRequest: passkeyTelemetry.requestHook,
    })
    return { fake, ceremony: passkeyTelemetry.wrap(fake), passkeyTelemetry }
  }

  const copied: string[] = []
  beforeEach(() => {
    copied.length = 0
    Object.assign(navigator, {
      clipboard: { writeText: async (text: string) => void copied.push(text) },
    })
  })

  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === label)

  /** Reports the modal on screen, then closes it; the body its report sent. */
  async function reported(): Promise<Record<string, unknown>> {
    const sent = () => fetchMock.mock.calls.filter(([url]) => url.endsWith("/error-reports"))
    const before = sent().length
    await act(async () => button("Report")!.click())
    await act(() => vi.waitFor(() => expect(sent()).toHaveLength(before + 1)))
    const [, init] = sent().at(-1)!
    act(() => button("Close")!.click())
    return JSON.parse(String(init!.body)) as Record<string, unknown>
  }
  const reportedEnv = async () => (await reported()).env as Record<string, unknown>
  const reference = () => container.querySelector('[data-testid="error-report-reference"]')

  it("reads Copied once the report is on the clipboard, and Copy again once the beat ends", async () => {
    await load()
    raise("Plain")
    await act(async () => button("Copy")!.click())
    expect(copied).toHaveLength(1)
    expect(button("Copied")).toBeDefined()
    act(() => seconds.set(3_000))
    expect(button("Copy")).toBeDefined()
  })

  it("keeps Copy when the browser refuses the clipboard", async () => {
    Object.assign(navigator, {
      clipboard: {
        writeText: async () => {
          throw new DOMException("Write permission denied.", "NotAllowedError")
        },
      },
    })
    await load()
    raise("Plain")
    await act(async () => button("Copy")!.click())
    expect(button("Copied")).toBeUndefined()
    expect(button("Copy")).toBeDefined()
  })

  it("keeps on a queued report the AAGUID of the other provider current when it was raised", async () => {
    const unnamed = "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f"
    const { fake, ceremony } = await load()
    fake.opts.aaguid = unnamed
    await ceremony.create(CREATE)
    raise("First")
    fake.opts.aaguid = ONEPASSWORD_AAGUID
    await ceremony.create(CREATE)
    raise("Second")

    expect(await reportedEnv()).toMatchObject({ provider: "other", aaguid: unnamed })
    const second = await reportedEnv()
    expect(second.provider).toBe("1password")
    expect(second).not.toHaveProperty("aaguid")
  })

  describe("a report carrying a passkey snapshot", () => {
    /** Bytes that look like real output: every byte distinct, so any slice of an encoding is found. */
    const secret = (seed: number) =>
      Uint8Array.from({ length: 32 }, (_, i) => (seed * 31 + i * 7 + 11) & 0xff)
    const CHALLENGE = secret(7)
    const SALT_FIRST = secret(5)
    const SALT_SECOND = secret(6)

    /** Every way a value could carry the bytes: hex, base64url, base64 and a run of its numbers. */
    const forms = (bytes: Uint8Array) => {
      const buffer = Buffer.from(bytes)
      return [
        buffer.toString("hex"),
        buffer.toString("base64url").slice(0, 16),
        buffer.toString("base64").slice(0, 16),
        Array.from(bytes.slice(0, 6)).join(","),
      ]
    }

    /** Fails on any string holding the ceremony's challenge, salts, credential id or user name. */
    function expectClean(text: string, credentialId: string, where: string): void {
      const secrets = { CHALLENGE, SALT_FIRST, SALT_SECOND }
      for (const [name, bytes] of Object.entries(secrets)) {
        for (const form of forms(bytes)) expect(text, `${where}: ${name}`).not.toContain(form)
      }
      expect(text, `${where}: the credential id`).not.toContain(credentialId)
      expect(text, `${where}: the user name`).not.toContain("alice")
    }

    /** A sign-in whose passkey answered without PRF: the snapshot of a real ceremony's reads. */
    async function refusedSignIn() {
      const { ceremony, passkeyTelemetry } = await load()
      const { credentialId } = await ceremony.create({ ...CREATE, prfFirstSalt: SALT_FIRST })
      const thrown = await passkeyTelemetry
        .track({ ceremony: "sign_in", flow: "enter" }, async (own) => {
          await own(ceremony).assert({
            rpId: "localhost",
            challenge: CHALLENGE,
            credentialIds: [credentialId],
            prfFirstSalt: SALT_FIRST,
            prfSecondSalt: SALT_SECOND,
          })
          throw noPrf()
        })
        .catch((e: unknown) => e)
      return { credentialId, thrown, diagnostics: passkeyTelemetry.diagnostics(thrown) }
    }

    it("copies the snapshot's text, sends the snapshot and shows its reference, with none of the ceremony's secrets", async () => {
      const { credentialId, thrown, diagnostics } = await refusedSignIn()
      act(() => report(thrown, "passkey", { title: "Passkey refused", diagnostics }))

      expect(reference()?.textContent).toContain(diagnostics.reference)
      expect(container.textContent).toContain(reportIncludesPasskey)
      await act(async () => button("Copy")!.click())
      expect(copied).toHaveLength(1)
      expect(copied[0]).toContain(passkeyDiagnosticsText(diagnostics))
      expectClean(copied[0]!, credentialId, "copied text")

      const body = await reported()
      expect(body.diagnostics).toEqual(JSON.parse(JSON.stringify(diagnostics)))
      expectClean(JSON.stringify(body), credentialId, "sent report")
    })

    it("copies and sends a failure's name and words with any key or id in them redacted", async () => {
      await load()
      const leaked = {
        "a PRF output": secret(8),
        "a key": secret(9),
        "a credential id": secret(10).slice(0, 16),
        "a user handle": secret(11).slice(0, 24),
        "a signature": Uint8Array.from({ length: 70 }, (_, i) => (i * 13 + 5) & 0xff),
      }
      const encodings = (bytes: Uint8Array) =>
        (["hex", "base64", "base64url"] as const).map((form) => Buffer.from(bytes).toString(form))
      // The worker's own text, as Firefox's SQLite worker refused the PXE store.
      const workerText = "Unknown failure"
      const message = `${workerText}: ${Object.values(leaked).flatMap(encodings).join(", ")}`
      const thrown = Object.assign(new Error(message), { name: "OperationError" })
      thrown.stack = `OperationError: ${message}\n    at resolve (${location.origin}/assets/sqlite-opfs.js:6:3701)`
      act(() => report(thrown, "pxe:boot", { title: "zk.money failed to start" }))
      await act(async () => button("Copy")!.click())
      const sent = JSON.stringify(await reported())

      for (const [where, text] of [
        ["copied text", copied[0]!],
        ["sent report", sent],
      ] as const) {
        expect(text, where).toContain(thrown.name)
        expect(text, where).toContain(workerText)
        for (const [name, bytes] of Object.entries(leaked)) {
          for (const encoded of encodings(bytes)) {
            for (let at = 0; at + 16 <= encoded.length; at++)
              expect(text, `${where}: ${name}`).not.toContain(encoded.slice(at, at + 16))
          }
        }
      }
    })

    it("leaves a report without one as it was: no snapshot sent, copied or shown", async () => {
      await load()
      raise("Plain")

      expect(reference()).toBeNull()
      expect(container.textContent).not.toContain(reportIncludesPasskey)
      await act(async () => button("Copy")!.click())
      expect(copied[0]).not.toMatch(/^reference: /m)
      expect(await reported()).not.toHaveProperty("diagnostics")
    })
  })

  it("shows a failure's generic words and none of its text, which its copied and sent reports keep", async () => {
    await load()
    const thrown = new TypeError("NetworkError when attempting to fetch resource.")
    act(() => report(thrown, "test:step"))

    expect(container.textContent).toContain(errorCatalog.unknown.words)
    expect(container.textContent).not.toContain(thrown.message)
    await act(async () => button("Copy")!.click())
    expect(copied[0]).toContain(thrown.message)
    expect(await reported()).toMatchObject({ type: thrown.name, message: thrown.message })
  })
})
