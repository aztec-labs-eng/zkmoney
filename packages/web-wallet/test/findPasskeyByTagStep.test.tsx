/**
 * "Find my passkey by tag" on /enter: offered where a sign-in failed on any device, the lookup
 * from the URL's tag or a typed one, the pinned prompt on a tap, every failure on its own card or
 * inline with a way back, one analytics event per outcome with the real code table, and a cancel
 * that ends the operation down to the writes that follow entry.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.setConfig({ testTimeout: 30_000 })

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  enterWithPasskey: vi.fn(),
  confirmTag: vi.fn(),
  lookup: vi.fn(),
  showReportableError: vi.fn(),
  fireEvent: vi.fn(),
  getConfig: vi.fn(),
  reservedNameHashes: vi.fn(),
}))

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => h.navigate,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ setObsidionAccount: vi.fn() }),
  useAztecContext: () => ({ obsidionWallet: { wallet: true } }),
  useContractServiceContext: () => ({ contractService: { service: true } }),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: h.getConfig,
}))
vi.mock("../src/features/onboarding/oxideOnboarding", async () => {
  const { matchWireNameHash } = await import("@obsidion/front-core")
  return {
    enterWithPasskey: h.enterWithPasskey,
    confirmTag: h.confirmTag,
    // The real matching, without the module that drags the Aztec stack in.
    reservedTagMatch: (hashes: `0x${string}`[], ensDomain: string, handle: string) =>
      hashes.map((hash) => matchWireNameHash(handle, ensDomain, hash)).find(Boolean) ?? null,
    // The class the screen matches by instanceof; the real one drags the Aztec stack in.
    PasskeyMismatchError: class PasskeyMismatchError extends Error {
      name = "PasskeyMismatchError"
      constructor() {
        super("that isn't the passkey this claim was started with")
      }
    },
  }
})
vi.mock("../src/features/onboarding/recoveryProbes", () => ({
  reservedNameHashes: h.reservedNameHashes,
}))
// The lookup is the only stand-in: the diagnosis and the code table are the real ones.
vi.mock("../src/features/onboarding/findPasskeyByTag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/onboarding/findPasskeyByTag")>()),
  lookupPasskeyByTag: h.lookup,
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ probePhoneReach: async () => "unknown", useLaptopRoute: () => {} }),
  peekAuthService: () => undefined,
}))
vi.mock("../src/features/onboarding/webRegistration", () => ({
  getPendingStore: () => ({ list: () => [] }),
}))
vi.mock("../src/features/paylink/claimStash", () => ({ peekClaimStash: () => undefined }))
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({ decodeLink: vi.fn() }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: h.showReportableError }))
// `failureCode` stays real, so the codes asserted below are the ones that reach the wire.
vi.mock("../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/analytics")>()),
  fireEvent: h.fireEvent,
}))
vi.mock("../src/features/onboarding/InvitationChrome", () => ({
  InvitationChrome: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock("../src/features/onboarding/OnboardingCard", () => ({
  OnboardingSpinnerBody: ({
    label,
    cancelLabel,
    onCancel,
  }: {
    label: string
    cancelLabel?: string
    onCancel?: () => void
  }) => (
    <div data-testid="spinner">
      {label}
      <button data-testid="spinner-cancel" onClick={onCancel}>
        {cancelLabel}
      </button>
    </div>
  ),
}))
vi.mock("../src/features/onboarding/steps/ConfirmTagModal", () => ({
  ConfirmTagModal: ({
    initialHandle,
    onConfirm,
    onClose,
  }: {
    initialHandle?: string
    onConfirm: (handle: string) => void
    onClose: () => void
  }) => (
    <div data-testid="confirm-tag" data-handle={initialHandle}>
      <button data-testid="confirm-tag-submit" onClick={() => onConfirm(initialHandle ?? "")} />
      <button data-testid="confirm-tag-close" onClick={onClose} />
    </div>
  ),
}))
vi.mock("../src/features/onboarding/steps/InvitationStep", () => ({ InvitationStep: () => null }))
vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({
    title,
    testId,
    isDisabled,
    isLoading,
    onClick,
  }: {
    title: string
    testId?: string
    isDisabled?: boolean
    isLoading?: boolean
    onClick?: () => void
  }) => (
    <button type="button" data-testid={testId} disabled={isDisabled || isLoading} onClick={onClick}>
      {title}
    </button>
  ),
  NumberedStepRow: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Icon: () => <i />,
}))

let container: HTMLDivElement
let root: Root

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))

const policyErrors = () => import("@obsidion/passkey-web")

async function render(path = "/enter", strictMode = false) {
  const { EnterAppScreen } = await import("../src/features/onboarding/EnterAppScreen")
  const tree = (
    <MemoryRouter initialEntries={[path]}>
      <EnterAppScreen />
    </MemoryRouter>
  )
  await act(async () => {
    root.render(strictMode ? <React.StrictMode>{tree}</React.StrictMode> : tree)
  })
  await flush()
}

type EnterOptions = {
  gate: () => Promise<{ signal: AbortSignal; route?: string; reach: string }>
  hints?: { credentialId: string; pubkeyHex: string }
  strictTag?: boolean
  signal?: AbortSignal
}
const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = async (id: string) => {
  await act(async () => byTestId(id)!.click())
  await flush()
}
const refused = () => byTestId("enter-refused")
const input = () => container.querySelector<HTMLInputElement>('input[aria-label="Your tag"]')!
const type = async (value: string) => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    setter.call(input(), value)
    input().dispatchEvent(new Event("input", { bubbles: true }))
  })
}
const submitField = async () => {
  await act(async () =>
    byTestId("by-tag-step")!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  )
  await flush()
}
const navigatedTo = (route: string) =>
  h.navigate.mock.calls.some((call) => (call as unknown[])[0] === route)
const lastOptions = () => {
  const calls = h.enterWithPasskey.mock.calls
  return calls[calls.length - 1][3] as EnterOptions
}
/** Every action_failed emitted, as (action, code) pairs, plus the resolved lookups. */
const failures = () =>
  h.fireEvent.mock.calls
    .filter((c) => c[0] === "action_failed")
    .map((c) => [(c[1] as { action: string }).action, (c[1] as { code: string }).code])
const resolvedEvents = () =>
  h.fireEvent.mock.calls.filter((c) => c[0] === "passkey_by_tag_lookup_resolved")

const L2 = `0x${"ac".repeat(32)}`
const OTHER = `0x${"bd".repeat(32)}`
const CANDIDATE = { credentialId: "cred-alice", pubkeyHex: "ab".repeat(64) }
const closed = () => new DOMException("closed", "NotAllowedError")
const named = (handle = "alice") => ({ entered: true, handle, address: L2, account: {} })
const resolvedLookup = (tag = "alice", moreKeys = false) =>
  h.lookup.mockResolvedValueOnce({
    kind: "resolved",
    tag,
    candidate: CANDIDATE,
    l2Address: L2,
    moreKeys,
  })
const nameless = () => ({
  entered: false,
  reason: "unclaimed",
  account: { getAddress: () => ({ toString: () => L2 }) },
  bootstrap: {
    address: "0xE0A0000000000000000000000000000000000001",
    signMessage: async () => "0xsig",
  },
  ensDomain: "zk.money",
})

const IOS =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1"
const userAgent = Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent")!
const onPhone = () =>
  Object.defineProperty(navigator, "userAgent", { value: IOS, configurable: true })

/** A closed first prompt on `path`, then the by-tag tap. */
async function arriveAndFindByTag(path = "/enter?handle=alice") {
  h.enterWithPasskey.mockRejectedValueOnce(closed())
  await render(path)
  await click("enter-by-tag")
}

/** The whole way to the "Sign in" tap: closed prompt, lookup resolved, found. */
async function reachFound(path = "/enter?handle=alice") {
  resolvedLookup()
  await arriveAndFindByTag(path)
  expect(byTestId("by-tag-found")).not.toBeNull()
}

const fetchMock = vi.fn()

beforeEach(() => {
  vi.resetModules()
  h.navigate.mockClear()
  h.enterWithPasskey.mockReset()
  h.confirmTag.mockReset()
  h.lookup.mockReset()
  h.showReportableError.mockClear()
  h.fireEvent.mockClear()
  h.reservedNameHashes.mockReset().mockResolvedValue([])
  h.getConfig.mockReturnValue({
    rpId: "localhost",
    campaignUrl: "https://launch.test.invalid",
    admissionGate: true,
    accountServiceTestMode: false,
  })
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  localStorage.clear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Object.defineProperty(navigator, "userAgent", userAgent)
  vi.unstubAllGlobals()
})

describe("the offer", () => {
  it("a closed first prompt lists the three causes with the laptop's line and offers the tag", async () => {
    h.enterWithPasskey.mockRejectedValueOnce(closed())
    await render()
    expect(refused()?.dataset.reason).toBe("PasskeyNotOfferedError")
    expect(byTestId("passkey-causes")?.querySelector("h3")?.textContent).toBe(
      "What could have gone wrong?",
    )
    expect(
      Array.from(
        byTestId("passkey-causes")?.querySelectorAll("strong") ?? [],
        (title) => title.textContent,
      ),
    ).toEqual(["It hasn't synced yet", "This browser can't see it", "It's a different tag"])
    expect(container.textContent).toContain("hasn't synced yet")
    expect(container.textContent).toContain(
      "the phone that holds the passkey is the one scanning the code",
    )
    expect(container.textContent).not.toContain("Safari on this phone")
    expect(container.textContent).toContain("different tag")
    expect(byTestId("enter-by-tag")?.textContent).toBe("Find my passkey by tag")
    expect(byTestId("enter-retry")).not.toBeNull()
    expect(byTestId("enter-cancel")).not.toBeNull()
    expect(failures()).toEqual([["enter", "passkey_prompt_closed"]])
  })

  it("on a phone the browser line says Safari", async () => {
    onPhone()
    h.enterWithPasskey.mockRejectedValueOnce(closed())
    await render()
    expect(refused()?.dataset.reason).toBe("PasskeyNotOfferedError")
    expect(container.textContent).toContain("open zk.money in Safari on this phone")
    expect(container.textContent).not.toContain("scanning the code")
    expect(byTestId("enter-by-tag")).not.toBeNull()
  })

  it("a passkey no anchor names offers the tag on a phone too", async () => {
    onPhone()
    h.enterWithPasskey.mockResolvedValueOnce({ entered: false, reason: "unknown" })
    await render()
    expect(refused()?.dataset.reason).toBe("NoWalletForPasskeyError")
    expect(byTestId("enter-by-tag")).not.toBeNull()
    expect(failures()).toEqual([["enter", "passkey_no_wallet"]])
  })
})

describe("the lookup", () => {
  it("with a handle in the URL the tap reads it at once, with no field, and shows what it found", async () => {
    h.enterWithPasskey.mockRejectedValueOnce(closed())
    await render("/enter?handle=Alice")
    let release!: (value: unknown) => void
    h.lookup.mockReturnValueOnce(new Promise((r) => (release = r)))
    await click("enter-by-tag")
    expect(h.lookup).toHaveBeenCalledWith("alice")
    expect(byTestId("by-tag-step")).toBeNull()
    expect(byTestId("spinner")?.textContent).toContain("Finding your passkey")

    await act(async () =>
      release({
        kind: "resolved",
        tag: "alice",
        candidate: CANDIDATE,
        l2Address: L2,
        moreKeys: true,
      }),
    )
    await flush()
    expect(byTestId("by-tag-found")).not.toBeNull()
    expect(container.textContent).toContain("Passkey found for @alice")
    // The resolved event carries the key count and nothing that names the account.
    expect(resolvedEvents()).toEqual([["passkey_by_tag_lookup_resolved", { more_keys: true }]])
    expect(h.enterWithPasskey).toHaveBeenCalledTimes(1)
  })

  it("without a handle the field asks, and Enter submits the normalised tag", async () => {
    h.enterWithPasskey.mockRejectedValueOnce(closed())
    await render()
    await click("enter-by-tag")
    expect(byTestId("by-tag-step")).not.toBeNull()
    expect(input().value).toBe("")
    resolvedLookup("bob")
    await type("@Bob")
    await submitField()
    expect(h.lookup).toHaveBeenCalledWith("bob")
    expect(byTestId("by-tag-found")).not.toBeNull()
  })

  it("an invalid tag shows the rule it broke and runs no lookup", async () => {
    await arriveAndFindByTag("/enter")
    await type("a b")
    expect(container.textContent).toContain("Letters, numbers and hyphens only")
    expect(byTestId("by-tag-lookup")).toHaveProperty("disabled", true)
    await submitField()
    expect(h.lookup).not.toHaveBeenCalled()
  })

  it("a tag the Registry does not know stays inline with both causes, the field editable", async () => {
    h.lookup.mockResolvedValueOnce({ kind: "notFound" })
    await arriveAndFindByTag()
    // The tag came from the URL, so the field opens prefilled with the error under it.
    expect(byTestId("by-tag-step")).not.toBeNull()
    expect(input().value).toBe("alice")
    expect(input().disabled).toBe(false)
    expect(byTestId("by-tag-notFound")?.textContent).toContain("No account found for @alice")
    expect(byTestId("by-tag-notFound")?.textContent).toContain("spelling")
    expect(byTestId("by-tag-notFound")?.textContent).toContain("try again in a few minutes")
    expect(refused()).toBeNull()
    expect(failures()).toEqual([
      ["enter", "passkey_prompt_closed"],
      ["enter:by-tag", "bytag_tag_not_found"],
    ])
    // Editing clears the notice; the next submit reads the new tag.
    await type("bob")
    expect(byTestId("by-tag-notFound")).toBeNull()
    resolvedLookup("bob")
    await submitField()
    expect(h.lookup).toHaveBeenLastCalledWith("bob")
  })

  it("a stale rollup says so inline", async () => {
    h.lookup.mockResolvedValueOnce({ kind: "staleRollup" })
    await arriveAndFindByTag()
    expect(byTestId("by-tag-staleRollup")?.textContent).toContain("earlier version of the network")
    expect(input().disabled).toBe(false)
    expect(failures().at(-1)).toEqual(["enter:by-tag", "bytag_stale_rollup"])
  })

  it.each([
    ["noKeyInstalled", "bytag_no_key_installed"],
    ["unreadable", "bytag_key_unreadable"],
  ] as const)("%s lands on the no-passkey card with no retry", async (kind, code) => {
    h.lookup.mockResolvedValueOnce({ kind, account: `0x${"11".repeat(20)}` })
    await arriveAndFindByTag()
    expect(refused()?.dataset.reason).toBe("NoPasskeyRecordedError")
    expect(container.textContent).toContain("No passkey is recorded for @alice yet")
    expect(byTestId("enter-retry")).toBeNull()
    expect(failures().at(-1)).toEqual(["enter:by-tag", code])

    await click("enter-different-tag")
    expect(refused()).toBeNull()
    expect(byTestId("by-tag-step")).not.toBeNull()
    expect(input().value).toBe("")

    await click("by-tag-cancel")
    expect(navigatedTo("/claim")).toBe(true)
  })

  it("the no-passkey card's cancel leaves for /claim", async () => {
    h.lookup.mockResolvedValueOnce({ kind: "noKeyInstalled", account: `0x${"11".repeat(20)}` })
    await arriveAndFindByTag()
    await click("enter-cancel")
    expect(navigatedTo("/claim")).toBe(true)
  })

  it("a read that could not reach the network retries the lookup, never a prompt", async () => {
    h.lookup.mockRejectedValueOnce(new Error("rpc down"))
    await arriveAndFindByTag()
    expect(byTestId("by-tag-lookupFailed")?.textContent).toContain("Couldn't reach the network")
    expect(refused()).toBeNull()
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(failures().at(-1)).toEqual(["enter:by-tag", "bytag_lookup_failed"])

    resolvedLookup()
    await click("by-tag-lookup-retry")
    expect(h.lookup).toHaveBeenCalledTimes(2)
    expect(h.lookup).toHaveBeenLastCalledWith("alice")
    expect(h.enterWithPasskey).toHaveBeenCalledTimes(1)
    expect(byTestId("by-tag-found")).not.toBeNull()
  })

  it("disables the field while the read is in flight and ignores a second submit", async () => {
    let release!: (value: unknown) => void
    h.lookup.mockReturnValueOnce(new Promise((r) => (release = r)))
    await arriveAndFindByTag("/enter")
    await type("alice")
    await submitField()
    expect(input().disabled).toBe(true)
    expect(byTestId("by-tag-lookup")).toHaveProperty("disabled", true)
    await submitField()
    expect(h.lookup).toHaveBeenCalledTimes(1)
    await act(async () => release({ kind: "notFound" }))
    await flush()
    expect(input().disabled).toBe(false)
  })

  it("a cancel while the read is in flight leaves for /claim and drops the answer", async () => {
    let release!: (value: unknown) => void
    h.lookup.mockReturnValueOnce(new Promise((r) => (release = r)))
    await arriveAndFindByTag()
    await click("spinner-cancel")
    expect(navigatedTo("/claim")).toBe(true)
    await act(async () =>
      release({
        kind: "resolved",
        tag: "alice",
        candidate: CANDIDATE,
        l2Address: L2,
        moreKeys: false,
      }),
    )
    await flush()
    expect(byTestId("by-tag-found")).toBeNull()
    expect(resolvedEvents()).toEqual([])
    expect(h.enterWithPasskey).toHaveBeenCalledTimes(1)
  })
})

describe("the pinned sign-in", () => {
  it("Sign in pins the found credential to the selected tag under the step's signal, and enters", async () => {
    await reachFound("/enter?handle=alice")
    h.enterWithPasskey.mockResolvedValueOnce(named())
    await click("by-tag-sign-in")
    expect(h.enterWithPasskey).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      "alice",
      expect.objectContaining({ hints: CANDIDATE, signal: expect.any(AbortSignal) }),
    )
    expect(lastOptions().signal?.aborted).toBe(false)
    expect(h.navigate).toHaveBeenCalledWith("/", { replace: true })
    expect(JSON.parse(localStorage.getItem("webwallet.identity")!)).toMatchObject({
      handle: "alice",
      address: L2,
    })
  })

  it("Try a different tag on the found step returns to an empty field", async () => {
    await reachFound()
    await click("by-tag-different")
    expect(byTestId("by-tag-found")).toBeNull()
    expect(byTestId("by-tag-step")).not.toBeNull()
    expect(input().value).toBe("")
  })

  it("the found step's Try a different tag is held while the pinned sign-in runs", async () => {
    await reachFound()
    h.enterWithPasskey.mockReturnValueOnce(new Promise(() => {}))
    await click("by-tag-sign-in")
    expect(byTestId("by-tag-different")!.hasAttribute("disabled")).toBe(true)
  })

  it("a typed tag is the one the pinned entry names, not the URL's", async () => {
    h.enterWithPasskey.mockRejectedValueOnce(closed())
    await render("/enter?handle=alice")
    h.lookup.mockResolvedValueOnce({ kind: "notFound" })
    await click("enter-by-tag")
    await type("bob")
    resolvedLookup("bob")
    await submitField()
    h.enterWithPasskey.mockResolvedValueOnce(named("bob"))
    await click("by-tag-sign-in")
    expect(h.enterWithPasskey.mock.calls.at(-1)![2]).toBe("bob")
  })

  it("a reservation names the claim by the tag the pinned entry used, never the URL's", async () => {
    const { namehash } = await import("viem/ens")
    h.enterWithPasskey.mockRejectedValueOnce(closed())
    await render("/enter?handle=alice")
    h.lookup.mockResolvedValueOnce({ kind: "notFound" })
    await click("enter-by-tag")
    await type("bob")
    resolvedLookup("bob")
    await submitField()
    h.enterWithPasskey.mockResolvedValueOnce(nameless())
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) })
    h.reservedNameHashes.mockResolvedValueOnce([
      namehash("alice.zk.money"),
      namehash("bob.zk.money"),
    ])
    await click("by-tag-sign-in")
    expect(h.navigate).toHaveBeenCalledWith("/claim/bob?resume=1", { replace: true })
    expect(navigatedTo("/claim/alice?resume=1")).toBe(false)
  })

  it("a pinned entry whose reservation lookup timed out keeps the by-tag way back", async () => {
    const { AccountServiceTimeoutError } = await import("@obsidion/front-core")
    await reachFound()
    h.enterWithPasskey.mockRejectedValueOnce(
      new AccountServiceTimeoutError("/domain/reservation", 15_000),
    )
    await click("by-tag-sign-in")
    expect(refused()?.dataset.reason).toBe("error")
    expect(failures()).not.toContainEqual(["enter:by-tag", "passkey_not_on_device"])
    expect(byTestId("enter-different-tag")).not.toBeNull()
    // The by-tag path already offers a different tag; the plain sign-in's pill is not repeated.
    expect(byTestId("enter-by-tag")).toBeNull()
  })

  it("on a laptop the phone steps hold the pinned prompt, and a local answer is refused as usual", async () => {
    const { PhoneRequiredError } = await policyErrors()
    await reachFound()
    h.enterWithPasskey.mockImplementationOnce(async (_w, _c, _h, options: EnterOptions) => {
      await options.gate()
      throw new PhoneRequiredError()
    })
    await click("by-tag-sign-in")
    expect(byTestId("route-picker")).not.toBeNull()
    expect(refused()).toBeNull()
    await click("route-this-device")
    expect(lastOptions().hints).toEqual(CANDIDATE)
    expect(refused()?.dataset.reason).toBe("PhoneRequiredError")
    expect(failures().at(-1)).toEqual(["enter:by-tag", "passkey_wrong_device"])
    // A refusal raised on this path still has the way back to the field.
    expect(byTestId("enter-different-tag")).not.toBeNull()
  })

  it("a pinned prompt that closed names the device, and its retry pins again without a read", async () => {
    onPhone()
    await reachFound()
    h.enterWithPasskey.mockRejectedValueOnce(closed())
    await click("by-tag-sign-in")
    expect(refused()?.dataset.reason).toBe("PasskeyNotOnDeviceError")
    expect(container.textContent).toContain("asked for @alice's passkey")
    expect(container.textContent).toContain("Safari on this phone")
    expect(byTestId("enter-different-tag")).not.toBeNull()
    expect(byTestId("enter-cancel")).not.toBeNull()
    expect(failures().at(-1)).toEqual(["enter:by-tag", "passkey_not_on_device"])

    h.enterWithPasskey.mockResolvedValueOnce(named())
    await click("enter-retry")
    expect(h.lookup).toHaveBeenCalledTimes(1)
    expect(lastOptions().hints).toEqual(CANDIDATE)
    expect(h.navigate).toHaveBeenCalledWith("/", { replace: true })
  })

  it("an unknown whose candidate derives the tag's account is an unconfirmed record, with a retry", async () => {
    await reachFound()
    h.enterWithPasskey.mockResolvedValueOnce({
      entered: false,
      reason: "unknown",
      credentialId: CANDIDATE.credentialId,
      addresses: [OTHER, L2],
    })
    await click("by-tag-sign-in")
    expect(refused()?.dataset.reason).toBe("RegistryUnanchoredError")
    expect(container.textContent).toContain("couldn't be confirmed")
    expect(byTestId("enter-retry")).not.toBeNull()
    expect(byTestId("enter-different-tag")).not.toBeNull()
    expect(failures().at(-1)).toEqual(["enter:by-tag", "registry_unanchored"])
  })

  it("an unknown whose candidates derive something else is a key mismatch, with no retry", async () => {
    await reachFound()
    h.enterWithPasskey.mockResolvedValueOnce({
      entered: false,
      reason: "unknown",
      credentialId: CANDIDATE.credentialId,
      addresses: [OTHER],
    })
    await click("by-tag-sign-in")
    expect(refused()?.dataset.reason).toBe("PasskeyKeyMismatchError")
    expect(container.textContent).toContain("doesn't reproduce @alice's account")
    expect(byTestId("enter-retry")).toBeNull()
    expect(byTestId("enter-different-tag")).not.toBeNull()
    expect(failures().at(-1)).toEqual(["enter:by-tag", "passkey_key_mismatch"])
  })

  it("a stored record that no longer reproduces is the same key mismatch", async () => {
    await reachFound()
    h.enterWithPasskey.mockResolvedValueOnce({
      entered: false,
      reason: "unknown",
      credentialId: CANDIDATE.credentialId,
      addresses: [L2],
      storedAddressMismatch: true,
    })
    await click("by-tag-sign-in")
    expect(refused()?.dataset.reason).toBe("PasskeyKeyMismatchError")
    expect(failures().at(-1)).toEqual(["enter:by-tag", "passkey_key_mismatch"])
  })

  it("a passkey that answered but is not the tag's keeps its row and is counted as the wrong credential", async () => {
    await reachFound()
    const { PasskeyMismatchError } = await import("../src/features/onboarding/oxideOnboarding")
    h.enterWithPasskey.mockRejectedValueOnce(new PasskeyMismatchError())
    await click("by-tag-sign-in")
    expect(refused()?.dataset.reason).toBe("PasskeyMismatchError")
    expect(container.textContent).toContain("opens a different account")
    expect(byTestId("enter-different-tag")).not.toBeNull()
    expect(failures().at(-1)).toEqual(["enter:by-tag", "passkey_wrong_credential"])
  })

  it("a confirm result drops the found step for the modal, defaulting to the selected tag", async () => {
    await reachFound()
    h.enterWithPasskey.mockResolvedValueOnce({
      entered: false,
      reason: "confirm",
      claim: {},
      account: { getAddress: () => ({ toString: () => L2 }) },
    })
    await click("by-tag-sign-in")
    expect(byTestId("by-tag-found")).toBeNull()
    expect(byTestId("confirm-tag")?.dataset.handle).toBe("alice")

    h.confirmTag.mockReturnValueOnce({ handle: "alice", address: L2 })
    await click("confirm-tag-submit")
    expect(h.navigate).toHaveBeenCalledWith("/", { replace: true })
  })

  it("closing the confirm modal after a by-tag entry cancels through the shared cancel", async () => {
    await reachFound()
    h.enterWithPasskey.mockResolvedValueOnce({
      entered: false,
      reason: "confirm",
      claim: {},
      account: { getAddress: () => ({ toString: () => L2 }) },
    })
    await click("by-tag-sign-in")
    const signal = lastOptions().signal!
    await click("confirm-tag-close")
    expect(signal.aborted).toBe(true)
    expect(navigatedTo("/claim")).toBe(true)
  })

  it("Try a different tag ends the pinned attempt and returns to an empty field", async () => {
    await reachFound()
    let attempt: AbortSignal | undefined
    h.enterWithPasskey.mockImplementationOnce(async (_w, _c, _h, options: EnterOptions) => {
      attempt = (await options.gate()).signal
      throw closed()
    })
    await click("by-tag-sign-in")
    await click("route-this-device")
    expect(refused()?.dataset.reason).toBe("PasskeyNotOnDeviceError")
    await click("enter-different-tag")
    expect(attempt?.aborted).toBe(true)
    expect(refused()).toBeNull()
    expect(byTestId("by-tag-step")).not.toBeNull()
    expect(input().value).toBe("")
    expect(h.navigate).not.toHaveBeenCalled()
  })

  it("cancel on the found step aborts the operation and leaves for /claim", async () => {
    await reachFound()
    await click("by-tag-cancel")
    expect(navigatedTo("/claim")).toBe(true)
  })

  it("cancel past the pinned prompt ends the attempt and the operation", async () => {
    await reachFound()
    let attempt: AbortSignal | undefined
    h.enterWithPasskey.mockImplementationOnce(async (_w, _c, _h, options: EnterOptions) => {
      attempt = (await options.gate()).signal
      await new Promise(() => {})
    })
    await click("by-tag-sign-in")
    await click("route-this-device")
    const signal = lastOptions().signal!
    expect(attempt?.aborted).toBe(false)
    await click("by-tag-cancel")
    expect(attempt?.aborted).toBe(true)
    expect(signal.aborted).toBe(true)
    expect(navigatedTo("/claim")).toBe(true)
  })
})

describe("the completion writes", () => {
  const CREDENTIAL = "cred-alice"
  const MAP_KEY = "obsidion.obsidion_web_passkey_identity_map"

  async function seedSession() {
    const { setActiveCredentialId, setActiveStorageId } = await import(
      "../src/platform/storage/activeStorage"
    )
    setActiveStorageId("storage-a")
    setActiveCredentialId(CREDENTIAL)
    localStorage.setItem(
      MAP_KEY,
      JSON.stringify({
        version: 1,
        entries: {
          [CREDENTIAL]: {
            credentialId: CREDENTIAL,
            rpId: "localhost",
            l2Address: L2,
            pubkey: "ab".repeat(64),
            isMskRoot: true,
            createdAt: 1,
          },
        },
      }),
    )
  }

  it("an entry reported after a cancel still completes: the account is already committed", async () => {
    await seedSession()
    const { usertagFor } = await import("../src/platform/auth/WebPasskeyIdentityMap")
    let release!: (value: unknown) => void
    await reachFound()
    h.enterWithPasskey.mockReturnValueOnce(new Promise((r) => (release = r)))
    await click("by-tag-sign-in")
    await click("by-tag-cancel")
    expect(navigatedTo("/claim")).toBe(true)
    await act(async () => release(named()))
    await flush()
    expect(JSON.parse(localStorage.getItem("webwallet.identity")!)).toMatchObject({
      handle: "alice",
    })
    expect(usertagFor("localhost", CREDENTIAL)).toBe("alice")
    expect(navigatedTo("/")).toBe(true)
  })

  it("a cancel while the waitlist verify is pending caches, emits and shows nothing", async () => {
    let release!: (value: unknown) => void
    fetchMock.mockReturnValueOnce(new Promise((r) => (release = r)))
    await reachFound()
    h.enterWithPasskey.mockResolvedValueOnce(nameless())
    await click("by-tag-sign-in")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await click("by-tag-cancel")
    h.fireEvent.mockClear()
    await act(async () =>
      release({ ok: true, status: 200, json: async () => ({ status: "granted" }) }),
    )
    await flush()
    expect(localStorage.getItem("webwallet.admission")).toBeNull()
    expect(h.fireEvent).not.toHaveBeenCalledWith("admission_checked", expect.anything())
    expect(refused()).toBeNull()
    expect(navigatedTo("/")).toBe(false)
  })

  it("a late verify failure after a cancel opens no error modal", async () => {
    let fail!: (err: unknown) => void
    fetchMock.mockReturnValueOnce(new Promise((_r, reject) => (fail = reject)))
    await reachFound()
    h.enterWithPasskey.mockResolvedValueOnce(nameless())
    await click("by-tag-sign-in")
    await click("by-tag-cancel")
    h.fireEvent.mockClear()
    await act(async () => fail(new Error("offline")))
    await flush()
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(h.fireEvent).not.toHaveBeenCalled()
    expect(refused()).toBeNull()
  })
})

describe("the reload guard", () => {
  const assign = vi.fn()
  const switchesTo = (id: string, result: unknown) =>
    h.enterWithPasskey.mockImplementationOnce(async () => {
      localStorage.setItem("webwallet.storageId", id)
      return result
    })

  beforeEach(() => {
    assign.mockClear()
    vi.stubGlobal("location", { assign, origin: "https://wallet.test" })
    localStorage.setItem("webwallet.storageId", "storage-a")
  })

  it("a by-tag entry that switched accounts reloads with the selected tag and strict=1, keeping next", async () => {
    h.enterWithPasskey.mockRejectedValueOnce(closed())
    await render("/enter?handle=alice&next=%2Frequest%23gift")
    h.lookup.mockResolvedValueOnce({ kind: "notFound" })
    await click("enter-by-tag")
    await type("bob")
    resolvedLookup("bob")
    await submitField()
    switchesTo("storage-b", named("bob"))
    await click("by-tag-sign-in")
    expect(assign).toHaveBeenCalledWith("/enter?handle=bob&strict=1&next=%2Frequest%23gift")
    expect(h.navigate).not.toHaveBeenCalled()
  })

  it("the strict remount asks for a strict entry under a signal, and a wrong remembered tag confirms", async () => {
    localStorage.setItem("webwallet.storageId", "storage-b")
    h.enterWithPasskey.mockResolvedValueOnce({
      entered: false,
      reason: "confirm",
      claim: {},
      account: { getAddress: () => ({ toString: () => L2 }) },
    })
    await render("/enter?handle=bob&strict=1")
    expect(lastOptions().strictTag).toBe(true)
    expect(lastOptions().signal).toBeInstanceOf(AbortSignal)
    expect(lastOptions().hints).toBeUndefined()
    expect(assign).not.toHaveBeenCalled()
    expect(byTestId("confirm-tag")?.dataset.handle).toBe("bob")
    expect(h.navigate).not.toHaveBeenCalled()
  })

  it("an ordinary entry that switched accounts reloads without strict", async () => {
    switchesTo("storage-b", named())
    await render("/enter?handle=alice")
    expect(assign).toHaveBeenCalledWith("/enter?handle=alice")
  })

  it("a cancel during the remounted entry aborts it, and an uncommitted answer after it shows nothing", async () => {
    localStorage.setItem("webwallet.storageId", "storage-b")
    let release!: (value: unknown) => void
    h.enterWithPasskey.mockReturnValueOnce(new Promise((r) => (release = r)))
    await render("/enter?handle=bob&strict=1")
    const signal = lastOptions().signal!
    await click("spinner-cancel")
    expect(signal.aborted).toBe(true)
    expect(navigatedTo("/claim")).toBe(true)
    await act(async () => release({ entered: false, reason: "unknown" }))
    await flush()
    expect(refused()).toBeNull()
    expect(failures()).toEqual([])
  })

  it("a switch that landed before a cancel still replaces the document", async () => {
    let release!: (value: unknown) => void
    h.enterWithPasskey.mockImplementationOnce(async () => {
      localStorage.setItem("webwallet.storageId", "storage-b")
      return new Promise((r) => (release = r))
    })
    await render("/enter?handle=bob")
    await click("spinner-cancel")
    expect(navigatedTo("/claim")).toBe(true)
    await act(async () => release(named("bob")))
    await flush()
    expect(assign).toHaveBeenCalledWith("/enter?handle=bob")
  })

  it("under StrictMode only the replayed arrival enters", async () => {
    localStorage.setItem("webwallet.storageId", "storage-b")
    const { GateCancelledError } = await import("../src/features/identity/ceremonyGate")
    // Screen wiring only: the stand-in ends the first arrival the way the real gate does when the
    // replay starts its own attempt (the gate's own suite pins that).
    h.enterWithPasskey.mockImplementation(async (_w, _c, _h, options: EnterOptions) => {
      await new Promise((r) => setTimeout(r, 0))
      if (options.signal?.aborted) throw new GateCancelledError()
      return named("bob")
    })
    await render("/enter?handle=bob&strict=1", true)
    expect(h.enterWithPasskey).toHaveBeenCalledTimes(2)
    const [first, second] = h.enterWithPasskey.mock.calls.map((c) => (c[3] as EnterOptions).signal!)
    expect(first.aborted).toBe(true)
    expect(second.aborted).toBe(false)
    expect(h.navigate.mock.calls.filter((c) => c[0] === "/")).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem("webwallet.identity")!)).toMatchObject({ handle: "bob" })
  })
})

describe("the code table", () => {
  it("the by-tag codes are distinct; the annotation pins each to FailureCode at typecheck", async () => {
    const { BY_TAG_FAILURE_CODES } = await import("../src/features/onboarding/findPasskeyByTag")
    type FailureCode = import("../src/lib/analytics").FailureCode
    const codes: FailureCode[] = [...Object.values(BY_TAG_FAILURE_CODES), "passkey_prompt_closed"]
    expect(new Set(codes).size).toBe(codes.length)
  })
})
