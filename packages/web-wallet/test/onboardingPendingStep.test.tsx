import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest"
import { AccountStorage, PendingRegistrationStore } from "@obsidion/front-core"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import type { Hex } from "viem"

const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const NAME_HASH = `0x${"77".repeat(32)}` as Hex
const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  fireEvent: vi.fn(),
  showReportableError: vi.fn(),
  getClaimStatus: vi.fn(),
  claimTag: vi.fn(),
  collectOnboardingKeys: vi.fn(),
  reusePasskeyAccount: vi.fn(),
  buildRetrySignDeps: vi.fn(),
  runDetectionTick: vi.fn(),
  buildWebDetectionDeps: vi.fn(),
  createAccount: vi.fn(),
  setObsidionAccount: vi.fn(),
  getAuthService: vi.fn(),
  realNavigation: false,
  useRealLandingStep: false,
  aztec: { obsidionWallet: { wallet: true } },
  config: {
    network: "testnet",
    l1ChainId: 11155111,
    l1RpcUrl: "http://127.0.0.1:8545",
    accountServiceUrl: "http://127.0.0.1:5060",
    accountServiceTestMode: false,
    rpId: "localhost",
    rpName: "zk.money",
  },
}))

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>()
  return {
    ...actual,
    // Records every call; forwards to the real router when a test opts in.
    useNavigate: () => {
      const real = actual.useNavigate()
      return ((...args: unknown[]) => {
        ;(h.navigate as (...a: unknown[]) => void)(...args)
        if (h.realNavigation) (real as (...a: never[]) => unknown)(...(args as never[]))
      }) as ReturnType<typeof actual.useNavigate>
    },
  }
})
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({
    createAccount: h.createAccount,
    setObsidionAccount: h.setObsidionAccount,
  }),
  useAztecContext: () => h.aztec,
  useConfigValue: () => ({ value: true, setValue: vi.fn() }),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => h.config,
}))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: h.fireEvent,
  lapTimer: () => () => 0,
  failureCode: () => "err",
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: h.showReportableError }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: h.getAuthService }))
// The DS drags in liquid-glass optics jsdom can't render; these tests are about surface + wiring.
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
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
  TextField: ({
    value,
    onChange,
    placeholder,
  }: {
    value: string
    onChange?: (value: string) => void
    placeholder?: string
  }) => (
    <input placeholder={placeholder} value={value} onChange={(e) => onChange?.(e.target.value)} />
  ),
  GradientHeroCard: ({
    title,
    subtitle,
    footer,
    avatar,
  }: {
    title?: React.ReactNode
    subtitle?: React.ReactNode
    footer?: React.ReactNode
    avatar?: React.ReactNode
  }) => (
    <div>
      {avatar}
      {title}
      {subtitle}
      {footer}
    </div>
  ),
  GradientInitialAvatar: () => null,
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  Spinner: () => null,
  IconCircle: () => null,
  AuroraBackground: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  TopNavIconButton: ({ onClick, ariaLabel }: { onClick?: () => void; ariaLabel?: string }) => (
    <button aria-label={ariaLabel} onClick={onClick}>
      x
    </button>
  ),
  NumberedStepRow: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock("../src/features/onboarding/AnalyticsConsentModal", () => ({
  AnalyticsConsentModal: () => null,
}))
vi.mock("../src/features/onboarding/InvitationChrome", () => ({
  InvitationChrome: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock("../src/features/onboarding/steps/InvitationStep", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../src/features/onboarding/steps/InvitationStep")
  >()
  return {
    InvitationStep: (props: Parameters<typeof actual.InvitationStep>[0]) =>
      h.useRealLandingStep ? (
        <actual.InvitationStep {...props} />
      ) : (
        <div>
          <button onClick={() => props.onUnlock("taga")}>landing-signin</button>
          {props.notice && (
            <span>
              {props.notice.kind === "taken"
                ? `taken:${props.notice.handle}`
                : props.notice.message}
            </span>
          )}
        </div>
      ),
  }
})
vi.mock("../src/features/onboarding/steps/CreateAccountModal", () => ({
  CreateAccountModal: ({
    onCreate,
    onCancel,
    error,
    busy,
    busyPhase,
  }: {
    onCreate: () => void
    onCancel: () => void
    error?: string
    busy?: boolean
    busyPhase?: "passkey" | "claim"
  }) => (
    <div>
      {busy
        ? busyPhase === "claim"
          ? "create-modal-claiming"
          : "create-modal-busy"
        : "create-modal"}
      {error && <span>{error}</span>}
      <button onClick={onCreate}>passkey-create</button>
      <button onClick={onCancel}>cancel-op</button>
    </div>
  ),
}))
vi.mock("../src/features/onboarding/steps/ClaimTagModal", () => ({
  ClaimTagModal: ({
    busy,
    onClaim,
    onCancel,
    error,
  }: {
    busy: boolean
    onClaim: () => void
    onCancel: () => void
    error?: string
  }) => (
    <div>
      {busy ? "claim-modal-busy" : "claim-modal"}
      {error && <span>{error}</span>}
      <button onClick={onClaim}>claim-tag</button>
      <button onClick={onCancel}>cancel-op</button>
    </div>
  ),
  AllSetModal: () => <div>all-set</div>,
}))
vi.mock("../src/features/onboarding/steps/OnboardingCarousel", () => ({
  OnboardingCarousel: ({ onDone }: { onDone: () => void }) => (
    <button onClick={onDone}>Let's go!</button>
  ),
}))
vi.mock("../src/features/onboarding/webRegistration", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/onboarding/webRegistration")>()),
  buildWebDetectionDeps: h.buildWebDetectionDeps,
  runDetectionTick: h.runDetectionTick,
}))
vi.mock("../src/features/onboarding/oxideOnboarding", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/onboarding/oxideOnboarding")>()),
  getClaimStatus: h.getClaimStatus,
  claimTag: h.claimTag,
  collectOnboardingKeys: h.collectOnboardingKeys,
  reusePasskeyAccount: h.reusePasskeyAccount,
  buildRetrySignDeps: h.buildRetrySignDeps,
}))
// The real buildRetrySignDeps (below) fetches the registration env; stub it so the unit test needs
// no L1. The tuple carries pool/depositFeeStore/token so the SIPA deriver constructs offline.
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  oxideEnvFor: vi.fn(async () => ({
    tuple: {
      pool: "0x00000000000000000000000000000000000000e1",
      depositFeeStore: "0x00000000000000000000000000000000000000e2",
      token: "0x00000000000000000000000000000000000000e3",
      registry: "0x00000000000000000000000000000000000000e4",
      rollupVersion: "3",
      ensDomain: "zk.money",
    },
    env: {
      registry: "0x00000000000000000000000000000000000000e4",
      factory: "0x00000000000000000000000000000000000000e5",
      ensDomain: "zk.money",
      resolver: "0x00000000000000000000000000000000000000e6",
      rollupVersion: 3n,
      l1ChainId: 11155111,
      feeToken: "0x00000000000000000000000000000000000000e3",
    },
    publicClient: {},
  })),
}))

const { OnboardingScreen } = await import("../src/features/onboarding/OnboardingScreen")
const { LostRegistrationNoticeCard } = await import(
  "../src/features/onboarding/LostRegistrationNoticeCard"
)
const { applyIdentityOutcome, getPendingStore } = await import(
  "../src/features/onboarding/webRegistration"
)
const { PasskeyMismatchError } = await import("../src/features/onboarding/oxideOnboarding")
const realOxideOnboarding = await vi.importActual<
  typeof import("../src/features/onboarding/oxideOnboarding")
>("../src/features/onboarding/oxideOnboarding")
const { loadWalletIdentity, saveWalletIdentity } = await import(
  "../src/features/identity/walletIdentity"
)

const fakeAccount = {
  getAddress: () => ({ toString: () => L2_ADDRESS }),
  getCompleteAddress: () => ({ toString: () => L2_ADDRESS }),
}
const fakeKeys = {
  account: fakeAccount,
  secretKey: { toString: () => `0x${"11".repeat(32)}` },
  authProvider: {},
  pubkeyHex: `0x${"22".repeat(64)}`,
}
const CLAIM = { signature: "0x", nonce: "1", deadline: "2" }

let container: HTMLDivElement
let root: Root

function baseRecord(
  over: Partial<PendingRegistrationRecord> = {},
): Omit<PendingRegistrationRecord, "account"> {
  return {
    tag: "taga",
    nameHash: NAME_HASH,
    l2Address: L2_ADDRESS,
    l1ChainId: 11155111,
    sipaAddress: "0x00000000000000000000000000000000000000c3",
    beneficiaryId: 1,
    depositToken: "0x00000000000000000000000000000000000000d4",
    broadcast: true,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: Date.now(),
    ...over,
  }
}

const seedRecord = (over: Partial<PendingRegistrationRecord> = {}) =>
  getPendingStore().upsert(ACCOUNT, {}, baseRecord(over))

const render = (path = "/claim") =>
  act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/claim/:handle?" element={<OnboardingScreen />} />
        </Routes>
      </MemoryRouter>,
    )
  })

const buttons = () => Array.from(container.querySelectorAll("button"))
const button = (label: string) => buttons().find((b) => b.textContent === label)
const click = (label: string) =>
  act(async () => {
    const target = button(label)
    if (!target) {
      throw new Error(`no button "${label}" — have: ${buttons().map((b) => b.textContent)}`)
    }
    target.click()
  })

/** A live session that claimed and went pending: keysRef holds the wizard keys. */
async function walkToPendingWithKeys(recordOver: Partial<PendingRegistrationRecord> = {}) {
  h.claimTag.mockImplementation(async (tag: string) => {
    await getPendingStore().upsert(ACCOUNT, {}, baseRecord({ tag, ...recordOver }))
    return { kind: "pending", claim: CLAIM, oxideAccount: ACCOUNT }
  })
  await render("/claim/taga")
  await click("landing-signin")
  await click("passkey-create")
  expect(container.textContent).toContain("Claiming @taga")
}

beforeEach(async () => {
  vi.clearAllMocks()
  ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
  localStorage.clear()
  await getPendingStore().load()
  h.realNavigation = false
  h.useRealLandingStep = false
  h.getClaimStatus.mockResolvedValue("reserved")
  h.createAccount.mockResolvedValue(fakeAccount)
  h.collectOnboardingKeys.mockResolvedValue(fakeKeys)
  h.reusePasskeyAccount.mockResolvedValue(fakeKeys)
  h.buildRetrySignDeps.mockReturnValue({ sign: true })
  h.runDetectionTick.mockResolvedValue("pending")
  h.buildWebDetectionDeps.mockImplementation(async (_config: unknown, extras = {}) => ({
    ...extras,
  }))
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe("pending step — retry with keys in memory", () => {
  it("runs a forced tick pinned to the record, with lazily-built sign-deps", async () => {
    await walkToPendingWithKeys()
    await click("Retry claiming @taga")

    expect(h.runDetectionTick).toHaveBeenCalledTimes(1)
    const [deps, opts] = h.runDetectionTick.mock.calls[0]
    expect(opts).toEqual({
      force: true,
      expectedRecord: { account: ACCOUNT, nameHash: NAME_HASH },
    })
    // The sign half builds only when invoked, from the in-memory keys — so a claim that reverted
    // (e.g. an expired NameClaim deadline) can still re-sign and retry.
    expect(h.buildRetrySignDeps).not.toHaveBeenCalled()
    expect(await deps.getSignDeps()).toEqual({ sign: true })
    // (tag, keys, config, wallet) — the broadcaster the retry wires needs the wallet + the record's tag.
    const retryCall = h.buildRetrySignDeps.mock.calls[0]
    expect(retryCall[1]).toBe(fakeKeys)
    expect(retryCall[2]).toBe(h.config)
    // Feedback, not a dead CTA: pending renders the persistent status line.
    expect(container.textContent).toContain("waiting for your deposit")
    expect(h.createAccount).toHaveBeenCalledTimes(1) // the walk only — never the pending step
  })

  it("a freshly seen deposit renders as deposit-confirming, not a no-op", async () => {
    await walkToPendingWithKeys()
    h.runDetectionTick.mockImplementation(async () => {
      await getPendingStore().upsert(ACCOUNT, { fundedAt: Date.now() })
      return "pending"
    })
    await click("Retry claiming @taga")
    expect(container.textContent).toContain("deposit seen — confirming…")
  })

  it("the sweep-confirming window renders its own copy", async () => {
    await walkToPendingWithKeys()
    h.runDetectionTick.mockImplementation(async () => {
      await getPendingStore().upsert(ACCOUNT, {
        fundedAt: Date.now(),
        sweptAt: Date.now(),
      })
      return "pending"
    })
    await click("Retry claiming @taga")
    expect(container.textContent).toContain("being confirmed on-chain")
  })

  it("a double-click while in flight runs one tick and keeps controls disabled until release", async () => {
    await walkToPendingWithKeys()
    let release!: (outcome: "pending") => void
    h.runDetectionTick.mockImplementation(() => new Promise((resolve) => (release = resolve)))
    await act(async () => {
      button("Retry claiming @taga")!.click()
      button("Retry claiming @taga")!.click()
    })
    expect(h.runDetectionTick).toHaveBeenCalledTimes(1)
    // The second click must not have toggled the shared busy state off mid-flight.
    expect(button("Checking your claim…")!.disabled).toBe(true)
    await act(async () => release("pending"))
    expect(button("Retry claiming @taga")!.disabled).toBe(false)
  })

  it("tick outcome failed steers to the landing with honest terminal copy", async () => {
    await walkToPendingWithKeys()
    h.runDetectionTick.mockImplementation(async () => {
      await getPendingStore().close(ACCOUNT, "failed_terminal")
      return "failed"
    })
    await click("Retry claiming @taga")

    expect(h.navigate).toHaveBeenCalledWith("/claim", { replace: true })
    expect(container.textContent).toContain("landing-signin")
    expect(container.textContent).toContain("try this one again later")
    expect(container.textContent).not.toContain("different tag")
  })

  it("tick outcome needs_recovery steers to enter", async () => {
    await walkToPendingWithKeys()
    h.runDetectionTick.mockResolvedValue("needs_recovery")
    await click("Retry claiming @taga")
    expect(h.navigate).toHaveBeenCalledWith("/enter", { replace: true })
  })

  it("a generic tick rejection reports and keeps the pending step mounted", async () => {
    await walkToPendingWithKeys()
    h.runDetectionTick.mockRejectedValue(new Error("boom"))
    await click("Retry claiming @taga")
    expect(h.showReportableError).toHaveBeenCalled()
    expect(container.textContent).toContain("Claiming @taga")
  })
})

describe("pending step — the whole surface pins the record's tag", () => {
  it("route handle for another tag feeds nothing: heading, urgency, prefill, and the retry target", async () => {
    await seedRecord({ startTime: Date.now() - 6 * 60_000 })
    await render("/claim/tagb")

    expect(container.textContent).toContain("Claiming @taga")
    expect(container.textContent).toContain("@taga has been waiting longer than expected")
    expect(container.textContent).not.toContain("tagb")

    await click("Use your passkey to finish")
    expect(h.reusePasskeyAccount).toHaveBeenCalledWith(h.aztec.obsidionWallet, L2_ADDRESS)
  })
})

describe("pending step — no-keys retry reuses the passkey directly", () => {
  it("one click reuses the pinned passkey and ticks", async () => {
    await seedRecord()
    await render()
    expect(button("Use your passkey to finish")).toBeTruthy()

    h.runDetectionTick.mockImplementation(async () => {
      await getPendingStore().close(ACCOUNT, "confirmed")
      return "confirmed"
    })
    await click("Use your passkey to finish")
    expect(h.reusePasskeyAccount).toHaveBeenCalledWith(h.aztec.obsidionWallet, L2_ADDRESS)
    expect(h.setObsidionAccount).toHaveBeenCalledWith(fakeAccount)
    expect(h.runDetectionTick).toHaveBeenCalledTimes(1)
    // Confirmed on this leg ends at the identity write + home — finishOnboarding never runs.
    expect(loadWalletIdentity()).toMatchObject({ handle: "taga", address: L2_ADDRESS })
    expect(loadWalletIdentity()?.pending).toBeUndefined()
    expect(h.navigate).toHaveBeenCalledWith("/", { replace: true })
    expect(container.textContent).not.toContain("all-set")
    expect(h.fireEvent).not.toHaveBeenCalledWith("onboarding_completed", expect.anything())
    expect(h.createAccount).not.toHaveBeenCalled()
  })

  it("a missing passkey renders inline copy, never the error modal", async () => {
    await seedRecord()
    await render()
    const err = new Error("no credential")
    err.name = "NotAllowedError"
    h.reusePasskeyAccount.mockRejectedValue(err)

    await click("Use your passkey to finish")
    expect(container.textContent).toContain("Couldn't find your passkey")
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(h.runDetectionTick).not.toHaveBeenCalled()
  })

  it("a mismatched passkey stops inline with nothing staged and no tick", async () => {
    await seedRecord()
    await render()
    h.reusePasskeyAccount.mockRejectedValue(new PasskeyMismatchError())

    await click("Use your passkey to finish")
    expect(container.textContent).toContain("isn't the passkey this claim was started with")
    expect(h.setObsidionAccount).not.toHaveBeenCalled()
    expect(h.runDetectionTick).not.toHaveBeenCalled()
    expect(h.showReportableError).not.toHaveBeenCalled()
  })
})

describe("pending step — escape, custody, and background closes", () => {
  it("start-over renders only while abandonment can succeed, live via the store", async () => {
    await seedRecord()
    await render()
    expect(button("Start over")).toBeTruthy()

    // A landed deposit hides the escape without a remount and shows the honest passive line.
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, { fundedAt: Date.now() })
    })
    expect(button("Start over")).toBeUndefined()
    expect(container.textContent).toContain("Start over isn't available")
  })

  it("a custody-holding record never offers the escape", async () => {
    await seedRecord({ fundedAt: Date.now() })
    await render()
    expect(button("Start over")).toBeUndefined()
    expect(container.textContent).toContain(
      "Start over isn't available while your earlier submission may still land.",
    )
  })

  it("start-over closes the record and lands on the claim landing without a loss notice", async () => {
    await seedRecord()
    await render()
    await click("Start over")

    expect(h.navigate).toHaveBeenCalledWith("/claim", { replace: true })
    expect(container.textContent).toContain("landing-signin")
    // The user chose this exit — it is not also reported back as a failure.
    expect(container.textContent).not.toContain("Registration failed")
  })

  it("a lost race closed by a background tick steers to the landing with the full outcome", async () => {
    await seedRecord()
    await render()
    await act(async () => {
      await getPendingStore().close(ACCOUNT, "failed_taken")
    })

    expect(h.navigate).toHaveBeenCalledWith("/claim", { replace: true })
    expect(container.textContent).toContain("landing-signin")
    expect(container.textContent).toContain("Tag not available")
  })

  it("a background confirm without a wallet identity steers to enter, never fabricating one", async () => {
    vi.useFakeTimers()
    await seedRecord()
    await render()
    await act(async () => {
      await getPendingStore().close(ACCOUNT, "confirmed")
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_600)
    })
    expect(h.navigate).toHaveBeenCalledWith("/enter", { replace: true })
    expect(loadWalletIdentity()).toBeNull()
  })

  it("a background confirm with the tag's identity settles home", async () => {
    vi.useFakeTimers()
    await seedRecord()
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1 })
    await render()
    await act(async () => {
      await getPendingStore().close(ACCOUNT, "confirmed")
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_600)
    })
    expect(h.navigate).toHaveBeenCalledWith("/", { replace: true })
  })

  it("a held tick that loses to a needs_recovery close never fabricates the identity", async () => {
    await seedRecord()
    await render()
    let release!: (outcome: "pending") => void
    h.runDetectionTick.mockImplementation(() => new Promise((resolve) => (release = resolve)))
    await click("Use your passkey to finish")
    expect(h.runDetectionTick).toHaveBeenCalledTimes(1)

    // A background tick settles needs_recovery while ours is held: identity retracted, record
    // closed confirmed — the ambiguous phase must never be read as a win.
    await act(async () => {
      saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
      applyIdentityOutcome("needs_recovery")
      await getPendingStore().close(ACCOUNT, "confirmed")
    })
    await act(async () => release("pending"))

    expect(loadWalletIdentity()).toBeNull()
    expect(h.navigate).toHaveBeenCalledWith("/enter", { replace: true })
    expect(h.navigate).not.toHaveBeenCalledWith("/", { replace: true })
  })

  it("terminal steering lands on a claim landing whose tag input is editable", async () => {
    h.realNavigation = true
    h.useRealLandingStep = true
    await seedRecord()
    await render("/claim/taga")
    h.runDetectionTick.mockImplementation(async () => {
      await getPendingStore().close(ACCOUNT, "failed_terminal")
      return "failed"
    })
    await click("Check status")

    const input = container.querySelector("input")
    expect(input).toBeTruthy()
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!
      .set!
    await act(async () => {
      setValue.call(input!, "freshtag")
      input!.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect((container.querySelector("input") as HTMLInputElement).value).toBe("freshtag")
  })
})

describe("pending step — retry prominence is keyed on record state", () => {
  it("a healthy custody-held record leads with the status check, not a dead retry", async () => {
    await seedRecord({ fundedAt: Date.now() })
    await render()
    expect(button("Use your passkey to finish")).toBeUndefined()
    expect(container.textContent).not.toContain("Retry claiming")
    const check = button("Check status")!
    expect(check).toBeTruthy()
    // The gradient mock carries no type attribute; the secondary-link variant does.
    expect(check.getAttribute("type")).toBeNull()
    expect(container.textContent).toContain("still being submitted")
  })

  it("no custody warrants the retry lead, with the status check as the secondary link", async () => {
    await seedRecord()
    await render()
    expect(button("Use your passkey to finish")).toBeTruthy()
    expect(button("Check status")!.getAttribute("type")).toBe("button")
  })

  it("escalation warrants the retry lead", async () => {
    await seedRecord({ fundedAt: Date.now(), retries: 3 })
    await render()
    expect(button("Use your passkey to finish")).toBeTruthy()
  })

  it("a record with no deposit yet warrants the retry lead", async () => {
    await seedRecord({ broadcast: false })
    await render()
    expect(button("Use your passkey to finish")).toBeTruthy()
  })

  it("expiry-scale age promotes the retry via the clock, without a remount", async () => {
    vi.useFakeTimers()
    await seedRecord({ fundedAt: Date.now(), startTime: Date.now() - 4.5 * 60_000 })
    await render()
    expect(button("Use your passkey to finish")).toBeUndefined()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(button("Use your passkey to finish")).toBeTruthy()
  })

  it("a live escalation write promotes the retry without a remount", async () => {
    await seedRecord({ fundedAt: Date.now() })
    await render()
    expect(button("Use your passkey to finish")).toBeUndefined()
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, { retries: 3 })
    })
    expect(button("Use your passkey to finish")).toBeTruthy()
  })
})

describe("pending step — urgency and wrong-chain states", () => {
  it("young records keep the calm copy; old ones escalate to the retry steer", async () => {
    await seedRecord()
    await render()
    expect(container.textContent).toContain("still being submitted")
    expect(container.textContent).not.toContain("waiting longer than expected")
  })

  it("the urgency copy flips in place once the record ages past the threshold", async () => {
    vi.useFakeTimers()
    await seedRecord({ startTime: Date.now() - 4.5 * 60_000 })
    await render()
    expect(container.textContent).not.toContain("waiting longer than expected")

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(container.textContent).toContain("@taga has been waiting longer than expected")
  })

  it("a wrong-chain record explains itself instead of offering the retry", async () => {
    await seedRecord({ l1ChainId: 1 })
    await render()
    expect(container.textContent).toContain("different network")
    expect(button("Use your passkey to finish")).toBeUndefined()
    expect(button("Check status")).toBeUndefined()
  })
})

describe("check status — ordering fix and custody heuristic", () => {
  it("consults the terminal phase before the stored-hash success heuristic", async () => {
    // A promoted hash on a record a background tick closed failed must not read as success.
    await seedRecord({ fundedAt: Date.now() })
    await render()
    h.runDetectionTick.mockImplementation(async () => {
      await getPendingStore().close(ACCOUNT, "failed_taken")
      return "pending"
    })
    await click("Check status")

    expect(h.navigate).toHaveBeenCalledWith("/claim", { replace: true })
    expect(loadWalletIdentity()).toBeNull()
    expect(container.textContent).toContain("landing-signin")
  })

  it("custody on a reloaded tab enters on the record's identity, marked pending", async () => {
    await seedRecord({ fundedAt: Date.now() })
    await render()
    await click("Check status")

    expect(h.runDetectionTick.mock.calls[0][1]).toEqual({
      force: true,
      expectedRecord: { account: ACCOUNT, nameHash: NAME_HASH },
    })
    expect(loadWalletIdentity()).toMatchObject({
      handle: "taga",
      address: L2_ADDRESS,
      pending: true,
    })
    expect(h.navigate).toHaveBeenCalledWith("/", { replace: true })
  })
})

describe("signup modals — chained create-then-claim (ULT-667)", () => {
  it("custody completes the signup: identity first, then All set! and the carousel", async () => {
    h.claimTag.mockResolvedValue({
      kind: "custody",
      confirmed: false,
      oxideAccount: ACCOUNT,
      claim: CLAIM,
    })
    await render("/claim/taga")
    await click("landing-signin")
    expect(container.textContent).toContain("create-modal")
    await click("passkey-create")

    // Identity saved BEFORE the carousel: closing the tab mid-carousel loses nothing.
    expect(loadWalletIdentity()).toMatchObject({ handle: "taga", address: L2_ADDRESS })
    expect(h.fireEvent).toHaveBeenCalledWith("onboarding_completed", expect.anything())
    expect(container.textContent).toContain("all-set")

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_600))
    })
    await click("Let's go!")
    expect(h.navigate).toHaveBeenCalledWith("/", { replace: true })
  })

  it("an already-claimed handle stays on the invitation page with a log-in lead", async () => {
    h.getClaimStatus.mockResolvedValue("claimed")
    await render("/claim/taga")
    await click("landing-signin")
    expect(container.textContent).toContain("taken:taga")
    expect(h.createAccount).not.toHaveBeenCalled()
  })

  it("a failed passkey ceremony shows an inline error and keeps the modal for retry", async () => {
    const err = new Error("nope")
    err.name = "NotAllowedError"
    h.createAccount.mockRejectedValueOnce(err)
    await render("/claim/taga")
    await click("landing-signin")
    await click("passkey-create")
    expect(container.textContent).toContain("passkey prompt was closed")
    expect(container.textContent).toContain("create-modal")
    expect(h.showReportableError).not.toHaveBeenCalled()

    h.claimTag.mockResolvedValue({
      kind: "custody",
      confirmed: false,
      oxideAccount: ACCOUNT,
      claim: CLAIM,
    })
    await click("passkey-create")
    expect(container.textContent).toContain("all-set")
  })

  it("a failed claim after passkey lands on the claim retry modal", async () => {
    h.claimTag.mockRejectedValueOnce(new Error("down"))
    await render("/claim/taga")
    await click("landing-signin")
    await click("passkey-create")
    expect(container.textContent).toContain("claim-modal")
    expect(container.textContent).toContain("Couldn't claim your tag")
    expect(h.createAccount).toHaveBeenCalledTimes(1)
  })

  it("cancelling the claim spinner stops the wait; a landed op still completes truthfully", async () => {
    let release!: (outcome: unknown) => void
    h.claimTag.mockImplementation(() => new Promise((resolve) => (release = resolve)))
    await render("/claim/taga")
    await click("landing-signin")
    await click("passkey-create")
    expect(container.textContent).toContain("create-modal-claiming")

    await click("cancel-op")
    expect(container.textContent).not.toContain("create-modal-claiming")

    // The op has no client-side abort — a submission that lands anyway surfaces the true outcome.
    await act(async () =>
      release({ kind: "custody", confirmed: false, oxideAccount: ACCOUNT, claim: CLAIM }),
    )
    expect(container.textContent).toContain("all-set")
    expect(loadWalletIdentity()).toMatchObject({ handle: "taga" })
  })
})

describe("LostRegistrationNoticeCard", () => {
  const renderCard = () =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <LostRegistrationNoticeCard />
        </MemoryRouter>,
      )
    })

  it("terminal failure copy is generic-honest and steers back to claiming", async () => {
    await seedRecord()
    await getPendingStore().close(ACCOUNT, "failed_terminal")
    await renderCard()

    expect(container.textContent).toContain("pick another tag, or try this one again later")
    expect(container.textContent).not.toContain("different tag")
    await click("Start over")
    expect(h.navigate).toHaveBeenCalledWith("/claim")
  })

  it("needs_recovery steers to enter, never to a new claim", async () => {
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    applyIdentityOutcome("needs_recovery")
    await renderCard()

    expect(container.textContent).toContain("Enter with your passkey")
    await click("Enter with your passkey")
    expect(h.navigate).toHaveBeenCalledWith("/enter")
  })
})

describe("reusePasskeyAccount — pre-commit expectedL2Address verification", () => {
  const SECRET = { toString: () => `0x${"33".repeat(32)}` }
  const recovered = () => ({
    candidates: { first: SECRET },
    authProvider: { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] },
    credentialId: "cred-1",
    pubkey: `0x${"44".repeat(64)}`,
    authenticatorType: "platform",
  })

  it("a mismatched passkey mutates nothing — only the pure derivation ran", async () => {
    const commitSecret = vi.fn()
    const recordRecoveryMetadata = vi.fn()
    h.getAuthService.mockReturnValue({
      recoverPasskey: async () => recovered(),
      commitSecret,
      recordRecoveryMetadata,
    })
    const deriveAccountAddress = vi.fn(async () => ({ toString: () => `0x${"ee".repeat(32)}` }))
    const createObsidionAccount = vi.fn()
    const storageGet = vi.spyOn(AccountStorage, "get")

    await expect(
      realOxideOnboarding.reusePasskeyAccount(
        { deriveAccountAddress, createObsidionAccount } as never,
        L2_ADDRESS,
      ),
    ).rejects.toBeInstanceOf(PasskeyMismatchError)
    expect(deriveAccountAddress).toHaveBeenCalledTimes(1)
    expect(commitSecret).not.toHaveBeenCalled()
    expect(createObsidionAccount).not.toHaveBeenCalled()
    expect(recordRecoveryMetadata).not.toHaveBeenCalled()
    expect(storageGet).not.toHaveBeenCalled()
    storageGet.mockRestore()
  })

  it("a matching passkey proceeds to adoption", async () => {
    const commitSecret = vi.fn()
    const recordRecoveryMetadata = vi.fn()
    h.getAuthService.mockReturnValue({
      recoverPasskey: async () => recovered(),
      commitSecret,
      recordRecoveryMetadata,
    })
    const addWebauthnAccount = vi.fn()
    const storageGet = vi
      .spyOn(AccountStorage, "get")
      .mockReturnValue({ addWebauthnAccount } as never)
    const wallet = {
      deriveAccountAddress: vi.fn(async () => ({ toString: () => L2_ADDRESS })),
      createObsidionAccount: vi.fn(async () => fakeAccount),
    }

    const keys = await realOxideOnboarding.reusePasskeyAccount(wallet as never, L2_ADDRESS)
    expect(keys.account).toBe(fakeAccount)
    expect(commitSecret).toHaveBeenCalledTimes(1)
    expect(recordRecoveryMetadata).toHaveBeenCalledTimes(1)
    expect(addWebauthnAccount).toHaveBeenCalledTimes(1)
    storageGet.mockRestore()
  })
})

describe("buildRetrySignDeps — re-broadcast half", () => {
  it("arms on any deployment (bootstrap-key gated), with the deriver + broadcast wired", async () => {
    const deps = await realOxideOnboarding.buildRetrySignDeps(
      "alice",
      fakeKeys as never,
      h.config as never,
    )
    expect(typeof deps.deriveRegistrationSipa).toBe("function")
    expect(typeof deps.broadcast).toBe("function")
    expect(deps.accountService).toBeDefined()
    expect(deps.beneficiaryId).toBe(1)
  })

  it("builds against a test-mode account-service too", async () => {
    const deps = await realOxideOnboarding.buildRetrySignDeps(
      "alice",
      fakeKeys as never,
      {
        ...h.config,
        accountServiceTestMode: true,
      } as never,
    )
    expect(deps.accountService).toBeDefined()
  })
})
