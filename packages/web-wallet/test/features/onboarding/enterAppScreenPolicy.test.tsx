import { testErrors } from "../../support/errors"
import React, { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { namehash } from "viem/ens"
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import type { Analytics } from "../../../src/lib/analytics"
import { leaveTestPage } from "../../support/page"
import copy from "@obsidion/wallet-features/onboarding/EnterAppScreen/EnterAppScreen.copy"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
vi.setConfig({ testTimeout: 30_000 })

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  enterWithPasskey: vi.fn(),
  fireEvent: vi.fn(),
  saveIdentity: vi.fn(),
  accountServiceTestMode: false,
  reservedNameHashes: vi.fn(),
  boundNameGrantOwner: vi.fn(),
  confirmTag: vi.fn(),
  typedTag: undefined as string | undefined,
  recordsStale: false as boolean | undefined,
  reach: "unknown" as "ok" | "no-hybrid" | "below-floor" | "unknown",
  lookup: vi.fn(),
  getOxideTuple: vi.fn(async () => ({})),
  recoverFromCache: vi.fn(async () => undefined),
}))

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => h.navigate,
}))
vi.mock("../../../../wallet-features/src/flows/onboarding/oxideOnboarding", async () => ({
  enterWithPasskey: h.enterWithPasskey,
}))
vi.mock("../../../../wallet-features/src/flows/onboarding/tagClaim", async () => {
  const { matchWireNameHash } = await import("@obsidion/front-core")
  return {
    confirmTag: h.confirmTag,
    reservedTagMatch: (hashes: `0x${string}`[], ensDomain: string, handle: string) =>
      hashes.map((hash) => matchWireNameHash(handle, ensDomain, hash)).find(Boolean) ?? null,
  }
})
vi.mock(
  "../../../../wallet-features/src/flows/onboarding/findPasskeyByTag",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../wallet-features/src/flows/onboarding/findPasskeyByTag")
    >()),
    lookupPasskeyByTag: h.lookup,
  }),
)
vi.mock(
  "../../../../front-core/src/engine/registration/recoveryProbes",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    reservedNameHashes: h.reservedNameHashes,
    boundNameGrantOwner: h.boundNameGrantOwner,
  }),
)
vi.mock("../../../src/session/account", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/session/account")>()),
  saveIdentity: h.saveIdentity,
}))
vi.mock("../../../../wallet-features/src/flows/paylink/sponsoredPaylink", () => ({
  decodeLink: vi.fn(),
}))
vi.mock("../../../src/ui/onboarding/InvitationChrome", () => ({
  InvitationChrome: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock("../../../src/ui/onboarding/OnboardingCard", () => ({
  OnboardingSpinnerBody: ({
    label,
    cancelLabel,
    onCancel,
  }: {
    label: string
    cancelLabel?: string
    onCancel?: () => void
  }) => (
    <div>
      {label}
      <button data-testid="spinner-cancel" onClick={onCancel}>
        {cancelLabel}
      </button>
    </div>
  ),
}))
vi.mock("../../../src/ui/onboarding/steps/ConfirmTagModal/ConfirmTagModal", () => ({
  ConfirmTagModal: ({
    initialHandle,
    error,
    submitTitle,
    start,
    onConfirm,
    onShowPasskeys,
    onBack,
    onClose,
  }: {
    initialHandle?: string
    error?: string
    submitTitle?: string
    start?: import("../../../src/ui/onboarding/steps/ConfirmTagModal/ConfirmTagModal").SignInStart
    onConfirm: (handle: string) => void
    onShowPasskeys?: () => void
    onBack?: () => void
    onClose: () => void
  }) => {
    if (start) {
      const live = start.prepared === "ready" && !start.busy
      return (
        <div data-testid="sign-in-start" data-prepared={start.prepared}>
          {start.candidates.map((c) => (
            <button
              key={c.credentialId}
              data-testid="sign-in-account"
              data-tag={c.usertag}
              disabled={!live}
              onClick={() => start.onCandidate(c)}
            />
          ))}
          {start.notice && <p data-testid={`by-tag-${start.notice.kind}`}>{start.notice.tag}</p>}
          <button
            data-testid="sign-in-login"
            disabled={!(start.submitReady && live)}
            onClick={() => onConfirm(start.value)}
          />
          <button data-testid="sign-in-show-passkeys" disabled={!live} onClick={onShowPasskeys} />
          <button data-testid="sign-in-close" onClick={onClose} />
        </div>
      )
    }
    return (
      <div
        data-testid="confirm-tag"
        data-handle={initialHandle}
        data-title={submitTitle ?? "Login"}
      >
        {error && <p data-testid="confirm-tag-error">{error}</p>}
        <button data-testid="confirm-back" onClick={onBack} />
        <button data-testid="confirm-tag-close" onClick={onClose} />
        <button
          data-testid="confirm-tag-submit"
          onClick={() => onConfirm(h.typedTag ?? initialHandle ?? "")}
        />
      </div>
    )
  },
}))
vi.mock("../../../src/ui/onboarding/steps/InvitationStep/InvitationStep", () => ({
  InvitationStep: () => null,
}))
vi.mock("../../../src/ui/onboarding/steps/CreateWalletStep/CreateWalletStep", () => ({
  CreateWalletStep: () => null,
}))
vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({
    title,
    testId,
    onClick,
  }: {
    title: string
    testId?: string
    onClick?: () => void
  }) => (
    <button data-testid={testId} onClick={onClick}>
      {title}
    </button>
  ),
  NumberedStepRow: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  TextLink: ({
    children,
    testId,
    onClick,
  }: {
    children?: React.ReactNode
    testId?: string
    onClick?: () => void
  }) => (
    <button data-testid={testId} onClick={onClick}>
      {children}
    </button>
  ),
  TopNavIconButton: ({
    ariaLabel,
    testId,
    onClick,
  }: {
    ariaLabel?: string
    testId?: string
    onClick?: () => void
  }) => <button aria-label={ariaLabel} data-testid={testId} onClick={onClick} />,
}))

let container: HTMLDivElement
let root: Root
let send: MockInstance<Analytics["fireEvent"]>

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))

type Entry = { pathname: string; search?: string; state?: unknown }

async function openPage() {
  const { walletStorage: saved } = await import("../../../src/platform/storage/walletStorage")
  await saved.flush()
  await (await import("../../support/page")).reloadDevice()
  const { namespaceOf, switchSession } = await import("../../../src/session/session")
  const { pageSessionDeps } = await import("../../../src/app/sessionDeps")
  const { sessionPage } = await import("../../support/session")
  const { defaultConfig } = await import("../../support/page")
  const { fixed } = await import("@obsidion/front-core")
  const { assignReads } = await import("../../support/fakeReads")
  const { pxeBoot } = await import("../../../src/platform/wallet")
  const target = { kind: "pxe", identity: {}, bootStartedAt: 0, attempts: 1 } as never
  const auth = {
    probePhoneReach: async () => h.reach,
    recoverFromCache: h.recoverFromCache,
    recordsStale: () => h.recordsStale === true,
  }
  const page = sessionPage(auth, {
    config: { ...defaultConfig, accountServiceTestMode: h.accountServiceTestMode },
    contractService: fixed("contractService", {} as never),
  })
  page.openWallet(
    pxeBoot(
      {} as never,
      target,
      async () => ({ wallet: true, node: {}, advance: async () => {} } as never),
      page.tabState,
      page.analytics,
      page.now,
    ),
  )
  page.wantWallet()
  await vi.waitFor(() => expect(page.wallet.get().status).toBe("ready"))
  assignReads(page.chain, { oxideTuple: h.getOxideTuple, resolveTag: vi.fn() })
  const deps = pageSessionDeps(page)
  switchSession(namespaceOf(page.device.get().storageId), {
    ...deps,
    open: (namespace) => ({ ...deps.open(namespace), signIn: undefined }),
  })
}

async function render(path: string | Entry = "/enter") {
  const { EnterAppScreen } = await import(
    "../../../src/ui/onboarding/EnterAppScreen/EnterAppScreen"
  )
  await openPage()
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path as string]}>
        <EnterAppScreen />
      </MemoryRouter>,
    )
  })
  await flush()
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)

const leaveAssign = vi.fn()
const addressed = (path: string) => {
  const url = new URL(path, "https://wallet.test")
  const { origin, host, href, pathname, search, hash } = url
  return { assign: leaveAssign, origin, host, href, pathname, search, hash }
}
const leftForSignInStart = () =>
  h.navigate.mock.calls.some((call) => (call as unknown[])[0] === "/claim")

const L2 = `0x${"ac".repeat(32)}`
const nameless = (address = L2) => ({
  entered: false,
  reason: "unclaimed",
  account: { getAddress: () => ({ toString: () => address }) },
  held: () => true,
  bootstrap: {
    address: "0xE0A0000000000000000000000000000000000001",
    signMessage: async () => "0xsig",
  },
  ensDomain: "zk.money",
})

const refused = () => container.querySelector<HTMLElement>('[data-testid="enter-refused"]')
const retry = () => container.querySelector<HTMLButtonElement>('[data-testid="enter-retry"]')!
const click = async (id: string) => {
  await act(async () => byTestId(id)!.click())
  await flush()
}

beforeEach(async () => {
  vi.resetModules()
  h.navigate.mockClear()
  h.enterWithPasskey.mockReset()
  h.lookup.mockReset().mockResolvedValue({ kind: "notFound" })
  h.getOxideTuple.mockReset().mockResolvedValue({})
  h.recoverFromCache.mockReset().mockResolvedValue(undefined)
  vi.mocked(testErrors().report).mockClear()
  h.fireEvent.mockClear()
  h.saveIdentity.mockClear()
  h.reservedNameHashes.mockReset().mockResolvedValue([])
  h.boundNameGrantOwner.mockReset().mockResolvedValue(false)
  h.confirmTag.mockReset()
  h.typedTag = undefined
  h.recordsStale = false
  h.reach = "unknown"
  h.accountServiceTestMode = false
  leaveAssign.mockClear()
  vi.stubGlobal("location", addressed("/enter"))
  localStorage.clear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = (await import("../../support/page")).pageRoot(container)
  const { testAnalytics } = await import("../../support/analytics")
  send = vi.spyOn(testAnalytics(), "fireEvent").mockImplementation(h.fireEvent)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  leaveTestPage()
  send.mockRestore()
})

describe("EnterAppScreen refusals", () => {
  it("a nameless account with no reservation is sent to finish signing up, not into the wallet", async () => {
    h.enterWithPasskey.mockResolvedValueOnce(nameless())
    await render()
    expect(h.reservedNameHashes).toHaveBeenCalledTimes(1)
    expect(refused()?.dataset.reason).toBe("GrantedRegistrationError")
    expect(h.saveIdentity).not.toHaveBeenCalled()
    expect(leftForSignInStart()).toBe(false)

    await act(async () => byTestId("enter-continue")!.click())
    await flush()
    expect(h.navigate).toHaveBeenCalledWith("/claim?resume=1", { replace: true })
  })
})

describe("EnterAppScreen reservation", () => {
  const hashOf = (tag: string) => namehash(`${tag}.zk.money`)
  const confirmStep = () => byTestId("confirm-tag")

  it("a lookup that fails after the commit is the network refusal; retry asks again, not the passkey", async () => {
    const { WalletError } = await import("@obsidion/front-core")
    await render("/enter?choose=1")
    h.enterWithPasskey.mockResolvedValueOnce(nameless())
    h.reservedNameHashes.mockRejectedValueOnce(new WalletError("timeout", "/domain/reservation"))
    await click("sign-in-show-passkeys")
    expect(refused()?.dataset.reason).toBe("error")
    expect(byTestId("enter-back")).toBeNull()
    expect(byTestId("enter-continue")).not.toBeNull()
    expect(h.fireEvent).not.toHaveBeenCalledWith("action_failed", {
      action: "enter",
      code: "passkey_prompt_closed",
    })
    expect(leftForSignInStart()).toBe(false)

    h.reservedNameHashes.mockResolvedValueOnce([hashOf("cris")])
    await act(async () => retry().click())
    await flush()
    expect(h.enterWithPasskey).toHaveBeenCalledTimes(1)
    expect(h.reservedNameHashes).toHaveBeenCalledTimes(2)
    expect(confirmStep()).not.toBeNull()
  })

  it("the committed refusal's way on continues the signup rather than starting one", async () => {
    h.enterWithPasskey.mockResolvedValueOnce(nameless())
    h.reservedNameHashes.mockRejectedValueOnce(new Error("offline"))
    await render()
    await act(async () => byTestId("enter-continue")!.click())
    await flush()
    expect(h.navigate).toHaveBeenCalledWith("/claim?resume=1", { replace: true })
  })

  it("closing the reserved step continues the signup, where the reserved tag is not refused", async () => {
    h.enterWithPasskey.mockResolvedValueOnce(nameless())
    h.reservedNameHashes.mockResolvedValueOnce([hashOf("cris")])
    await render()
    await act(async () => byTestId("confirm-tag-close")!.click())
    await flush()
    expect(h.navigate).toHaveBeenCalledWith("/claim?resume=1", { replace: true })
  })
})

describe("EnterAppScreen confirm step", () => {
  const confirmResult = () => ({
    entered: false,
    reason: "confirm",
    claim: {},
    account: { getAddress: () => ({ toString: () => L2 }) },
    held: () => true,
  })
  const unmatchedLine = async (thrown: unknown) => {
    h.enterWithPasskey.mockResolvedValueOnce(confirmResult())
    h.confirmTag.mockImplementationOnce(() => {
      throw thrown
    })
    await render()
    await click("confirm-tag-submit")
    return byTestId("confirm-tag-error")?.textContent
  }

  it("leads with the error's own words where it has them", async () => {
    const { WalletError } = await import("@obsidion/front-core")
    const { errorCopy } = await import("@obsidion/wallet-features/errorCatalog")
    const { fmt } = await import("../../../src/lib/fmt")
    const error = new WalletError("wallet.notReady")
    expect(await unmatchedLine(error)).toBe(
      fmt(copy.tagUnmatchedDetail, { message: errorCopy(error) ?? "" }),
    )
  })

  it("asks for another try where the error has no words", async () => {
    expect(await unmatchedLine(new Error("offline"))).toBe(copy.tagUnmatched)
  })
})
