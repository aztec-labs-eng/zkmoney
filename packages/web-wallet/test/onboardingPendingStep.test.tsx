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
  asked: true,
  aztec: { obsidionWallet: { wallet: true } },
  config: {
    network: "testnet",
    l1ChainId: 11155111,
    l1RpcUrl: "http://127.0.0.1:8545",
    accountServiceUrl: "http://127.0.0.1:5060",
    accountServiceTestMode: false,
    rpId: "localhost",
    rpName: "zk.money",
    l1Chain: { name: "Sepolia" },
  },
  /** What the fake registry answers for REGISTRATION_MIN / REGISTRATION_FEE. */
  amounts: { minimum: 0n, fee: 0n },
  /** What the fake token answers for balanceOf(sipa). */
  balance: 0n,
  /** The oxide tuple the fake manifest serves. */
  tuple: { registry: "0x00000000000000000000000000000000000000e4" } as Record<string, string>,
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
  useConfigValue: () => ({ value: h.asked, setValue: vi.fn() }),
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
  GradientSpinner: () => <span>spinner</span>,
  ConfirmationSheetDetailRow: ({
    label,
    value,
  }: {
    label: React.ReactNode
    value: React.ReactNode
  }) => (
    <div>
      {label}
      {value}
    </div>
  ),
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
  AnalyticsConsentModal: ({ onChoose }: { onChoose: (granted: boolean) => void }) => (
    <div>
      <button onClick={() => onChoose(true)}>Share anonymous data</button>
      <button onClick={() => onChoose(false)}>No thanks</button>
    </div>
  ),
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
  getOxideTuple: vi.fn(async () => h.tuple),
  l1PublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "REGISTRATION_MIN"
        ? h.amounts.minimum
        : functionName === "REGISTRATION_FEE"
        ? h.amounts.fee
        : h.balance,
  }),
  oxideEnvFor: vi.fn(async () => ({
    tuple: {
      pool: "0x00000000000000000000000000000000000000e1",
      depositFeeStore: "0x00000000000000000000000000000000000000e2",
      token: "0x00000000000000000000000000000000000000e3",
      registry: "0x00000000000000000000000000000000000000e4",
      sipaFactory: "0x00000000000000000000000000000000000000e7",
      rollupVersion: "3",
      ensDomain: "zk.money",
    },
    env: {
      registry: "0x00000000000000000000000000000000000000e4",
      factory: "0x00000000000000000000000000000000000000e5",
      ensDomain: "zk.money",
      resolverOperator: "0x00000000000000000000000000000000000000e6",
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
const { loadRegistrationTerms, saveRegistrationTerms } = await import(
  "../src/features/onboarding/registrationTerms"
)
const { hasCachedAdmission, hasWalletEntry } = await import("../src/features/identity/admission")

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
const CLAIM = { signature: "0x", nonce: "1", deadline: "4102444800" }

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
/** The clickable spinner beside the address — the step's manual check. */
const checkControl = () =>
  container.querySelector('button[aria-label="Check again"]') as HTMLButtonElement | null
const clickCheck = () =>
  act(async () => {
    const target = checkControl()
    if (!target) throw new Error("no check control beside the address")
    target.click()
  })
const button = (label: string) => buttons().find((b) => b.textContent === label)
/** The terms CTA carries the quote ("Deposit 11 DAI"), so the walks click it by its verb. */
const clickDeposit = () =>
  act(async () => {
    const target = buttons().find((b) => b.textContent?.startsWith("Deposit"))
    if (!target) throw new Error(`no Deposit button — have: ${buttons().map((b) => b.textContent)}`)
    target.click()
  })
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
  await act(async () =>
    buttons()
      .find((b) => b.textContent?.startsWith("Deposit"))!
      .click(),
  )
  expect(container.textContent).toContain("@taga")
}

/** Lets the async registry amounts read land. */
const settleReads = () => act(async () => new Promise((r) => setTimeout(r, 0)))

beforeEach(async () => {
  vi.clearAllMocks()
  // The quote must come from the constants here, never from a developer's .env.local.
  vi.stubEnv("VITE_REGISTRATION_MIN", "")
  vi.stubEnv("VITE_REGISTRATION_FEE", "")
  ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
  localStorage.clear()
  await getPendingStore().load()
  h.realNavigation = false
  h.useRealLandingStep = false
  h.asked = true
  h.getClaimStatus.mockResolvedValue("reserved")
  h.tuple = { registry: "0x00000000000000000000000000000000000000e4" }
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
  vi.unstubAllEnvs()
})

describe("pending step — retry with keys in memory", () => {
  it("runs a forced tick pinned to the record, with lazily-built sign-deps", async () => {
    await walkToPendingWithKeys({ broadcast: false })
    await click("Register @taga")

    expect(h.runDetectionTick).toHaveBeenCalledTimes(1)
    const [deps, opts] = h.runDetectionTick.mock.calls[0]
    expect(opts).toEqual({
      force: true,
      expectedRecord: { account: ACCOUNT, nameHash: NAME_HASH },
    })
    // The sign half builds only when invoked, from the in-memory keys — so a claim that reverted
    // (e.g. an expired NameClaim deadline) can still re-sign and retry.
    expect(h.buildRetrySignDeps).not.toHaveBeenCalled()
    expect(await deps.getSignDeps()).toMatchObject({ sign: true })
    // (tag, keys, config, wallet) — the broadcaster the retry wires needs the wallet + the record's tag.
    const retryCall = h.buildRetrySignDeps.mock.calls[0]
    expect(retryCall[1]).toBe(fakeKeys)
    expect(retryCall[2]).toBe(h.config)
    // Feedback, not a dead CTA: the check state sits beside the address.
    expect(container.textContent).toContain("Checked just now")
    expect(h.createAccount).toHaveBeenCalledTimes(1) // the walk only — never the pending step
  })

  it("a freshly seen deposit renders as deposit-confirming, not a no-op", async () => {
    await walkToPendingWithKeys({ broadcast: false })
    h.runDetectionTick.mockImplementation(async () => {
      await getPendingStore().upsert(ACCOUNT, { fundedAt: Date.now() })
      return "pending"
    })
    await click("Register @taga")
    expect(container.textContent).toContain("Deposit received for @taga")
  })

  it("the sweep-confirming window renders its own copy", async () => {
    await walkToPendingWithKeys({ broadcast: false })
    h.runDetectionTick.mockImplementation(async () => {
      await getPendingStore().upsert(ACCOUNT, {
        fundedAt: Date.now(),
        sweptAt: Date.now(),
      })
      return "pending"
    })
    await click("Register @taga")
    expect(container.textContent).toContain("being confirmed on-chain")
  })

  it("a double-click while in flight runs one tick and keeps controls disabled until release", async () => {
    await walkToPendingWithKeys({ broadcast: false })
    let release!: (outcome: "pending") => void
    h.runDetectionTick.mockImplementation(() => new Promise((resolve) => (release = resolve)))
    await act(async () => {
      button("Register @taga")!.click()
      button("Register @taga")!.click()
    })
    expect(h.runDetectionTick).toHaveBeenCalledTimes(1)
    // The second click must not have toggled the shared busy state off mid-flight.
    expect(button("Checking your claim…")!.disabled).toBe(true)
    await act(async () => release("pending"))
    expect(button("Register @taga")!.disabled).toBe(false)
  })

  it("tick outcome failed steers to the landing with honest terminal copy", async () => {
    await walkToPendingWithKeys({ broadcast: false })
    h.runDetectionTick.mockImplementation(async () => {
      await getPendingStore().close(ACCOUNT, "failed_terminal")
      return "failed"
    })
    await click("Register @taga")

    expect(h.navigate).toHaveBeenCalledWith("/claim", { replace: true })
    expect(container.textContent).toContain("landing-signin")
    expect(container.textContent).toContain("try this one again later")
    expect(container.textContent).not.toContain("different tag")
  })

  it("tick outcome needs_recovery steers to enter", async () => {
    await walkToPendingWithKeys({ broadcast: false })
    h.runDetectionTick.mockResolvedValue("needs_recovery")
    await click("Register @taga")
    expect(h.navigate).toHaveBeenCalledWith("/enter", { replace: true })
  })

  it("a generic tick rejection reports and keeps the pending step mounted", async () => {
    await walkToPendingWithKeys({ broadcast: false })
    h.runDetectionTick.mockRejectedValue(new Error("boom"))
    await click("Register @taga")
    expect(h.showReportableError).toHaveBeenCalled()
    expect(container.textContent).toContain("@taga")
  })
})

describe("pending step — the whole surface pins the record's tag", () => {
  it("route handle for another tag feeds nothing: heading, urgency, prefill, and the retry target", async () => {
    await seedRecord({ fundedAt: Date.now(), startTime: Date.now() - 6 * 60_000 })
    await render("/claim/tagb")

    expect(container.textContent).toContain("@taga")
    expect(container.textContent).toContain("@taga has been waiting longer than expected")
    expect(container.textContent).not.toContain("tagb")

    await click("Register @taga")
    expect(h.reusePasskeyAccount).toHaveBeenCalledWith(h.aztec.obsidionWallet, L2_ADDRESS, {
      credentialId: undefined,
      pubkeyHex: undefined,
    })
  })
})

describe("pending step — no-keys retry reuses the passkey directly", () => {
  it("one click reuses the pinned passkey and ticks", async () => {
    await seedRecord({ broadcast: false })
    await render()
    expect(button("Register @taga")).toBeTruthy()

    h.runDetectionTick.mockImplementation(async () => {
      await getPendingStore().close(ACCOUNT, "confirmed")
      return "confirmed"
    })
    await click("Register @taga")
    expect(h.reusePasskeyAccount).toHaveBeenCalledWith(h.aztec.obsidionWallet, L2_ADDRESS, {
      credentialId: undefined,
      pubkeyHex: undefined,
    })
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
    await seedRecord({ broadcast: false })
    await render()
    const err = new Error("no credential")
    err.name = "NotAllowedError"
    h.reusePasskeyAccount.mockRejectedValue(err)

    await click("Register @taga")
    expect(container.textContent).toContain("Couldn't find your passkey")
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(h.runDetectionTick).not.toHaveBeenCalled()
  })

  it("a mismatched passkey stops inline with nothing staged and no tick", async () => {
    await seedRecord({ broadcast: false })
    await render()
    h.reusePasskeyAccount.mockRejectedValue(new PasskeyMismatchError())

    await click("Register @taga")
    expect(container.textContent).toContain("isn't the passkey this claim was started with")
    expect(h.setObsidionAccount).not.toHaveBeenCalled()
    expect(h.runDetectionTick).not.toHaveBeenCalled()
    expect(h.showReportableError).not.toHaveBeenCalled()
  })
})

describe("pending step — escape, custody, and background closes", () => {
  it("the only exit is log out: the record is never abandoned from this screen", async () => {
    await seedRecord()
    await render()
    expect(button("Start over")).toBeUndefined()
    expect(button("Log out")).toBeTruthy()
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
    await seedRecord({ broadcast: false })
    await render()
    let release!: (outcome: "pending") => void
    h.runDetectionTick.mockImplementation(() => new Promise((resolve) => (release = resolve)))
    await click("Register @taga")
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
    await clickCheck()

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

describe("pending step — deferred broadcast behind the revealed address", () => {
  const walkDeferred = async (done: Promise<boolean>) => {
    h.claimTag.mockImplementation(async (tag: string) => {
      await getPendingStore().upsert(ACCOUNT, {}, baseRecord({ tag, broadcast: false }))
      return { kind: "pending", claim: CLAIM, oxideAccount: ACCOUNT, broadcastDone: done }
    })
    await render("/claim/taga")
    await click("landing-signin")
    await act(async () =>
      buttons()
        .find((b) => b.textContent?.startsWith("Deposit"))!
        .click(),
    )
  }

  it("reveals the address while publishing, holds the retry, then relaxes when it lands", async () => {
    let release!: (ok: boolean) => void
    await walkDeferred(new Promise<boolean>((r) => (release = r)))
    // Address on screen, broadcast still in flight: publishing note, no retry pill.
    expect(container.textContent).toContain("0x00000000000000000000000000000000000000c3")
    expect(container.textContent).toContain("Publishing your deposit address…")
    expect(button("Register @taga")).toBeUndefined()
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, { broadcast: true })
      release(true)
    })
    expect(container.textContent).not.toContain("Publishing your deposit address…")
    expect(h.buildRetrySignDeps).not.toHaveBeenCalled()
  })

  it("a failed deferred broadcast retries once in-session without a prompt", async () => {
    h.buildRetrySignDeps.mockResolvedValue({ sign: true })
    h.runDetectionTick.mockResolvedValue("pending")
    let release!: (ok: boolean) => void
    await walkDeferred(new Promise<boolean>((r) => (release = r)))
    const ticksBefore = h.runDetectionTick.mock.calls.length
    await act(async () => {
      release(false)
    })
    // The silent retry ran a forced tick armed with sign deps — no passkey ceremony involved.
    expect(h.runDetectionTick.mock.calls.length).toBe(ticksBefore + 1)
    const [, opts] = h.runDetectionTick.mock.calls.at(-1)!
    expect(opts).toMatchObject({ force: true })
    const [, extras] = h.buildWebDetectionDeps.mock.calls.at(-1)!
    await (extras as { getSignDeps: () => Promise<unknown> }).getSignDeps()
    expect(h.buildRetrySignDeps).toHaveBeenCalledTimes(1)
    expect(h.reusePasskeyAccount).not.toHaveBeenCalled()
  })
})

describe("pending step — the status check runs itself", () => {
  it("re-checks the claim every interval without a click", async () => {
    vi.useFakeTimers()
    await seedRecord()
    await render()
    const calls = h.runDetectionTick.mock.calls.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(24_050)
    })
    expect(h.runDetectionTick.mock.calls.length).toBe(calls + 1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(24_000)
    })
    expect(h.runDetectionTick.mock.calls.length).toBe(calls + 2)
  })
})

describe("pending step — retry prominence is keyed on record state", () => {
  it("a healthy custody-held record leads with the status check, not a dead retry", async () => {
    await seedRecord({ fundedAt: Date.now() })
    await render()
    expect(button("Register @taga")).toBeUndefined()
    expect(checkControl()).toBeTruthy()
    expect(container.textContent).toContain("Your deposit is in")
  })

  it("a healthy record awaiting its deposit leads with the status check, not a retry", async () => {
    await seedRecord()
    await render()
    expect(button("Register @taga")).toBeUndefined()
    expect(checkControl()).toBeTruthy()
  })

  it("an unbroadcast record offers the retry beside the status check, never as the lead", async () => {
    await seedRecord({ broadcast: false })
    await render()
    expect(button("Register @taga")).toBeTruthy()
    expect(checkControl()).toBeTruthy()
  })

  it("escalation offers the retry", async () => {
    await seedRecord({ fundedAt: Date.now(), retries: 3 })
    await render()
    expect(button("Register @taga")).toBeTruthy()
  })

  it("expiry-scale age promotes the retry via the clock, without a remount", async () => {
    vi.useFakeTimers()
    await seedRecord({ fundedAt: Date.now(), startTime: Date.now() - 4.5 * 60_000 })
    await render()
    expect(button("Register @taga")).toBeUndefined()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(button("Register @taga")).toBeTruthy()
  })

  it("a live escalation write promotes the retry without a remount", async () => {
    await seedRecord({ fundedAt: Date.now() })
    await render()
    expect(button("Register @taga")).toBeUndefined()
    await act(async () => {
      await getPendingStore().upsert(ACCOUNT, { retries: 3 })
    })
    expect(button("Register @taga")).toBeTruthy()
  })
})

describe("pending step — urgency and wrong-chain states", () => {
  it("a record awaiting its deposit says what to do, and never ages into urgency", async () => {
    await seedRecord({ startTime: Date.now() - 60 * 60_000 })
    await render()
    expect(container.textContent).toContain("@taga is reserved for you")
    expect(container.textContent).toContain("@taga is reserved for you")
    expect(container.textContent).not.toContain("waiting longer than expected")
  })

  it("the urgency copy flips in place once a funded record ages past the threshold", async () => {
    vi.useFakeTimers()
    await seedRecord({ fundedAt: Date.now(), startTime: Date.now() - 4.5 * 60_000 })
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
    expect(button("Register @taga")).toBeUndefined()
    expect(checkControl()).toBeNull()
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
    await clickCheck()

    expect(h.navigate).toHaveBeenCalledWith("/claim", { replace: true })
    expect(loadWalletIdentity()).toBeNull()
    expect(container.textContent).toContain("landing-signin")
  })

  it("custody on a reloaded tab enters on the record's identity, marked pending", async () => {
    await seedRecord({ fundedAt: Date.now() })
    await render()
    await clickCheck()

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
    expect(container.textContent).toContain("Register @taga")
    // Deposit runs the passkey ceremony itself: no explainer click in between.
    await clickDeposit()
    expect(h.createAccount).toHaveBeenCalledTimes(1)

    // Identity saved BEFORE the carousel: closing the tab mid-carousel loses nothing.
    expect(loadWalletIdentity()).toMatchObject({ handle: "taga", address: L2_ADDRESS })
    // `named` mirrors the identity write: a handle was saved, so this is a named completion.
    expect(h.fireEvent).toHaveBeenCalledWith(
      "onboarding_completed",
      expect.objectContaining({ named: true }),
    )
    expect(container.textContent).toContain("all-set")

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_600))
    })
    await click("Let's go!")
    expect(h.navigate).toHaveBeenCalledWith("/", { replace: true })
  })

  it("Let's go! asks for analytics consent before entering the wallet", async () => {
    h.asked = false
    h.claimTag.mockResolvedValue({
      kind: "custody",
      confirmed: false,
      oxideAccount: ACCOUNT,
      claim: CLAIM,
    })
    await render("/claim/taga")
    await click("landing-signin")
    await clickDeposit()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_600))
    })
    await click("Let's go!")
    expect(h.navigate).not.toHaveBeenCalled()
    await click("Share anonymous data")
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(h.fireEvent).toHaveBeenCalledWith("onboarding_started", {
      has_claim_link: true,
      entry: "link",
    })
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
    await clickDeposit()
    expect(container.textContent).toContain("passkey prompt was closed")
    expect(buttons().some((b) => b.textContent?.startsWith("Deposit"))).toBe(true)
    expect(h.showReportableError).not.toHaveBeenCalled()

    h.claimTag.mockResolvedValue({
      kind: "custody",
      confirmed: false,
      oxideAccount: ACCOUNT,
      claim: CLAIM,
    })
    await clickDeposit()
    expect(container.textContent).toContain("all-set")
  })

  it("a failed claim after passkey lands on the claim retry modal", async () => {
    h.claimTag.mockRejectedValueOnce(new Error("down"))
    await render("/claim/taga")
    await click("landing-signin")
    await clickDeposit()
    expect(container.textContent).toContain("claim-modal")
    expect(container.textContent).toContain("Couldn't claim your tag")
    expect(h.createAccount).toHaveBeenCalledTimes(1)
  })

  it("cancelling the claim spinner stops the wait; a landed op still completes truthfully", async () => {
    let release!: (outcome: unknown) => void
    h.claimTag.mockImplementation(() => new Promise((resolve) => (release = resolve)))
    await render("/claim/taga")
    await click("landing-signin")
    await clickDeposit()
    expect(container.textContent).toContain("Preparing deposit address")

    await click("Cancel")
    expect(container.textContent).not.toContain("Preparing deposit address")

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

describe("pending step — the deposit gate (registration-fee.md Campaign)", () => {
  const TERMS = {
    fee: "0",
    minDeposit: "10000000000000000000",
    nonce: "1",
    deadline: "9999999999",
    signature: "0x00",
  }

  const claimWithWaiver = () =>
    h.claimTag.mockImplementation(async (tag: string) => {
      await getPendingStore().upsert(ACCOUNT, {}, baseRecord({ tag }))
      return {
        kind: "pending",
        claim: { ...CLAIM, deadline: "4102444800", terms: TERMS },
        oxideAccount: ACCOUNT,
      }
    })

  it("a free name that chose Deposit still gets the address, fee shown as waived", async () => {
    claimWithWaiver()
    await render("/claim/taga?fee=waived")
    await click("landing-signin")
    await clickDeposit()

    expect(container.textContent).toContain("@taga is reserved for you")
    expect(container.textContent).toContain("Registration feeWaived")
    expect(button("Enter now, deposit later")).toBeTruthy()
    expect(container.textContent).not.toContain("all-set")
  })

  it("a free name that chose to enter first skips the gate: the wallet opens pending, terms kept for the reminder", async () => {
    claimWithWaiver()
    await render("/claim/taga?fee=waived")
    await click("landing-signin")
    await click("I'll do this later")

    expect(container.textContent).toContain("all-set")
    expect(container.textContent).not.toContain("Deposit to register")
    expect(loadWalletIdentity()).toMatchObject({
      handle: "taga",
      address: L2_ADDRESS,
      pending: true,
    })
    expect(loadRegistrationTerms(ACCOUNT)).toEqual({
      account: ACCOUNT,
      tag: "taga",
      deadline: 4102444800,
      fee: "0",
      minDeposit: "10000000000000000000",
      feeWaived: true,
    })
  })

  it("without a waiver the gate quotes the registry's minimum, fee and total on the deposit chain", async () => {
    h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    try {
      await walkToPendingWithKeys()
      await settleReads()
      const text = container.textContent!
      expect(text).toContain("@taga is reserved for you")
      expect(text).toContain("Send at least 15 DAI on Sepolia to")
      expect(text).toContain("Minimum deposit5 DAI")
      expect(text).toContain("Registration fee10 DAI")
      expect(text).toContain("Total to send15 DAI")
      expect(text).toContain("Reserved until")
      expect(checkControl()).toBeTruthy()
      expect(button("Register @taga")).toBeUndefined()
      expect(button("Enter now, deposit later")).toBeUndefined()
      expect(loadRegistrationTerms(ACCOUNT)?.feeWaived).toBe(false)
    } finally {
      h.amounts = { minimum: 0n, fee: 0n }
    }
  })

  it("a waived reload shows the fee as waived and can enter now, deposit later", async () => {
    await seedRecord()
    saveRegistrationTerms({ account: ACCOUNT, tag: "taga", deadline: 4102444800, feeWaived: true })
    await render()
    expect(container.textContent).toContain("Registration feeWaived")
    expect(container.textContent).toContain("enter now and deposit before the reservation ends")

    await click("Enter now, deposit later")
    expect(loadWalletIdentity()).toMatchObject({
      handle: "taga",
      address: L2_ADDRESS,
      pending: true,
    })
    expect(h.navigate).toHaveBeenCalledWith("/", { replace: true })
  })
})

describe("pending step — deposit feedback", () => {
  it("a landed deposit shows as received with its amount and nudges one forced tick", async () => {
    vi.useFakeTimers()
    await seedRecord()
    await render()
    expect(container.textContent).toContain("@taga is reserved for you")

    h.balance = 15n * 10n ** 18n
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_500)
    })
    expect(container.textContent).toContain("Deposit received for @taga")
    expect(container.textContent).toContain("Deposit received: 15 DAI")
    expect(h.runDetectionTick).toHaveBeenCalledTimes(1)
    expect(h.runDetectionTick.mock.calls[0][1]).toMatchObject({ force: true })
    h.balance = 0n
  })

  it("a deposit short of the quote prices the top-up and keeps the address, no celebration", async () => {
    vi.useFakeTimers()
    h.amounts = { minimum: 10n * 10n ** 18n, fee: 1n * 10n ** 18n }
    await seedRecord()
    await render()

    h.balance = 5n * 10n ** 18n
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_500)
    })
    expect(container.textContent).toContain("5 of 11 DAI received. Send at least")
    expect(container.textContent).toContain("6 DAI")
    expect(container.textContent).not.toContain("Deposit received")
    expect(container.textContent).not.toContain("Confirming your name")
    expect(
      container.querySelector('[aria-label="Pay DAI to the registration deposit address"]'),
    ).toBeTruthy()

    h.balance = 11n * 10n ** 18n
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_500)
    })
    expect(container.textContent).toContain("Deposit received: 11 DAI")
    h.balance = 0n
    h.amounts = { minimum: 0n, fee: 0n }
  })
})

describe("pending step — an expired reservation", () => {
  const auth = {
    clear: vi.fn(),
    rootCredentialId: vi.fn(async () => undefined as string | undefined),
  }
  const expiredTerms = () =>
    saveRegistrationTerms({
      account: ACCOUNT,
      tag: "taga",
      deadline: Math.floor(Date.now() / 1000) - 60,
      feeWaived: false,
    })
  beforeEach(() => {
    auth.clear.mockClear()
    h.getAuthService.mockReturnValue(auth)
  })

  it("says so, hides the address, and leads with registering again", async () => {
    await seedRecord()
    expiredTerms()
    await render()
    expect(container.textContent).toContain("Reservation expired")
    expect(container.textContent).toContain("ended before a deposit arrived")
    expect(container.textContent).not.toContain("Send at least")
    expect(button("Register @taga again")).toBeTruthy()
    expect(button("Register @taga")).toBeUndefined()
  })

  it("a still-free name is re-claimed through the re-broadcast branch, with the new deadline kept", async () => {
    await seedRecord()
    expiredTerms()
    await render()
    h.getClaimStatus.mockResolvedValue("reserved")
    h.tuple = { registry: "0x00000000000000000000000000000000000000e4" }
    const freshDeadline = String(Math.floor(Date.now() / 1000) + 7200)
    h.buildRetrySignDeps.mockReturnValue({
      accountService: { signDomain: vi.fn(async () => ({ ...CLAIM, deadline: freshDeadline })) },
    })
    h.runDetectionTick.mockImplementation(async (deps: { getSignDeps: () => Promise<any> }) => {
      const sign = await deps.getSignDeps()
      await sign.accountService.signDomain({ nameHash: NAME_HASH, userAddress: ACCOUNT })
      await getPendingStore().upsert(ACCOUNT, { broadcast: true })
      return "pending"
    })

    await click("Register @taga again")
    expect(h.runDetectionTick).toHaveBeenCalledTimes(1)
    expect(h.runDetectionTick.mock.calls[0][1]).toMatchObject({ force: true })
    expect(loadRegistrationTerms(ACCOUNT)?.deadline).toBe(Number(freshDeadline))
    expect(getPendingStore().current()?.broadcast).toBe(true)
    expect(container.textContent).not.toContain("Reservation expired")
    expect(container.textContent).toContain("Send at least")
  })

  it("a name the registry now shows as someone else's ends the attempt: record closed, fresh start", async () => {
    await seedRecord()
    expiredTerms()
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    await render()
    h.getClaimStatus.mockResolvedValue("claimed")

    await click("Register @taga again")
    expect(getPendingStore().current()).toBeNull()
    expect(getPendingStore().list()[0]?.phase).toBe("failed_taken")
    expect(auth.clear).toHaveBeenCalledTimes(1)
    expect(loadWalletIdentity()).toBeNull()
    expect(container.textContent).toContain("taken:taga")
    expect(h.runDetectionTick).not.toHaveBeenCalled()
  })
})

describe("pending step — log out", () => {
  it("leaves the deposit screen for the landing without touching the record, even with custody", async () => {
    await seedRecord({ fundedAt: Date.now() })
    saveWalletIdentity({ handle: "taga", address: L2_ADDRESS, claimedAt: 1, pending: true })
    await render("/claim/taga")

    await click("Log out")
    expect(container.textContent).toContain("landing-signin")
    expect(loadWalletIdentity()).toBeNull()
    expect(getPendingStore().current()?.fundedAt).toBeDefined()
    expect(h.navigate).toHaveBeenCalledWith("/claim", { replace: true })
  })
})

describe("campaign hand-off — the URL's tag and passkey win", () => {
  const auth = {
    clear: vi.fn(),
    rootCredentialId: vi.fn(async () => undefined as string | undefined),
  }
  beforeEach(() => {
    auth.clear.mockClear()
    auth.rootCredentialId.mockResolvedValue(undefined)
    h.getAuthService.mockReturnValue(auth)
  })

  it("an in-flight record for another tag neither captures the wizard nor survives (no custody)", async () => {
    await seedRecord({ tag: "oldtag" })
    await render("/claim/newtag?entry=passkey&cred=c1&pk=ab")
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(container.textContent).toContain("Register @newtag")
    expect(container.textContent).not.toContain("oldtag")
    expect(getPendingStore().current()).toBeNull()
  })

  it("a funded record for another tag stays tracked, and the wizard still opens on the URL's tag", async () => {
    await seedRecord({ tag: "oldtag", fundedAt: Date.now() })
    await render("/claim/newtag?entry=passkey&cred=c1&pk=ab")
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(container.textContent).toContain("Register @newtag")
    expect(getPendingStore().current()?.tag).toBe("oldtag")
  })

  it("a different local identity or root passkey is signed out before the hand-off passkey is used", async () => {
    saveWalletIdentity({ handle: "someoneelse", address: L2_ADDRESS, claimedAt: 1 })
    auth.rootCredentialId.mockResolvedValue("other-cred")
    await render("/claim/newtag?entry=passkey&cred=c1&pk=ab")
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(auth.clear).toHaveBeenCalledTimes(1)
    expect(loadWalletIdentity()).toBeNull()
    expect(container.textContent).toContain("Register @newtag")
  })

  it("the same passkey and tag leave the local session alone", async () => {
    saveWalletIdentity({ handle: "newtag", address: L2_ADDRESS, claimedAt: 1, pending: true })
    auth.rootCredentialId.mockResolvedValue("c1")
    await render("/claim/newtag?entry=passkey&cred=c1&pk=ab")
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(auth.clear).not.toHaveBeenCalled()
    expect(loadWalletIdentity()?.handle).toBe("newtag")
  })
})

describe("deposit terms step — before any passkey prompt", () => {
  it("quotes the terms and the campaign's benefits, then goes on to the passkey", async () => {
    h.amounts = { minimum: 5n * 10n ** 18n, fee: 10n * 10n ** 18n }
    try {
      await render("/claim/taga?fee=waived&until=1700000000")
      await click("landing-signin")
      await settleReads()
      const text = container.textContent!
      expect(text).toContain("Register @taga")
      expect(text).toContain("Free registration from the campaign")
      expect(text).toContain("Minimum deposit5 DAI")
      expect(text).toContain("Registration feeWaived")
      expect(text).not.toContain("Total to send")
      expect(text).toContain("Reserved until")
      expect(text).not.toContain("create-modal")
      expect(h.createAccount).not.toHaveBeenCalled()
      expect(button("I'll do this later")).toBeTruthy()

      await click("Deposit 5 DAI")
      expect(h.createAccount).toHaveBeenCalledTimes(1)
    } finally {
      h.amounts = { minimum: 0n, fee: 0n }
    }
  })

  it("a campaign hand-off opens on the terms and asserts the existing passkey in one step", async () => {
    h.claimTag.mockImplementation(async (tag: string) => {
      await getPendingStore().upsert(ACCOUNT, {}, baseRecord({ tag }))
      return { kind: "pending", claim: CLAIM, oxideAccount: ACCOUNT }
    })
    await render("/claim/taga?entry=passkey&cred=cred-1&pk=ab12")
    expect(container.textContent).toContain("Register @taga")
    // The hand-off must not trap a user who does not want to deposit yet.
    expect(button("I'll do this later")).toBeTruthy()

    await clickDeposit()
    expect(h.reusePasskeyAccount).toHaveBeenCalledWith(h.aztec.obsidionWallet, undefined, {
      credentialId: "cred-1",
      pubkeyHex: "ab12",
    })
    expect(h.createAccount).not.toHaveBeenCalled()
    expect(h.claimTag).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("@taga is reserved for you")
  })

  it("the hand-off's I'll do this later enters on the campaign passkey without claiming", async () => {
    await render("/claim/taga?entry=passkey&cred=cred-1&pk=ab12")
    expect(container.textContent).toContain("Register @taga")

    await click("I'll do this later")

    // The campaign already made the passkey: assert it, never mint a second one.
    expect(h.reusePasskeyAccount).toHaveBeenCalledWith(h.aztec.obsidionWallet, undefined, {
      credentialId: "cred-1",
      pubkeyHex: "ab12",
    })
    expect(h.createAccount).not.toHaveBeenCalled()
    // The name is left for Home to prompt for; entering must not spend a claim on it.
    expect(h.claimTag).not.toHaveBeenCalled()
    // Entering nameless from a prefilled claim link must not persist the URL's tag as a claimed
    // name — a handle here would wave the nameless wallet past NameGate.
    const identity = loadWalletIdentity()
    expect(identity).not.toBeNull()
    expect(identity?.handle).toBeUndefined()
    expect(h.fireEvent).toHaveBeenCalledWith(
      "onboarding_completed",
      expect.objectContaining({ named: false }),
    )
  })
})

describe("admission gate on — the enter-first offer follows the campaign's grant (ULT-805)", () => {
  const HANDOFF = "/claim/taga?entry=passkey&src=campaign&access=granted&fee=waived&cred=c1&pk=ab"
  const TERMS = {
    fee: "0",
    minDeposit: "10000000000000000000",
    nonce: "1",
    deadline: "9999999999",
    signature: "0x00",
  }
  let gateOffConfig: typeof h.config

  const answerAdmission = (body: unknown) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
    )
  const claimWaived = () =>
    h.claimTag.mockImplementation(async (tag: string) => {
      await getPendingStore().upsert(ACCOUNT, {}, baseRecord({ tag }))
      return { kind: "pending", claim: { ...CLAIM, terms: TERMS }, oxideAccount: ACCOUNT }
    })
  const seedWaivedRecord = async () => {
    await seedRecord()
    saveRegistrationTerms({ account: ACCOUNT, tag: "taga", deadline: 4102444800, feeWaived: true })
  }

  beforeEach(() => {
    gateOffConfig = h.config
    h.config = { ...h.config, campaignUrl: "https://launch.test.invalid" } as typeof h.config
    claimWaived()
  })
  afterEach(() => {
    h.config = gateOffConfig
    vi.unstubAllGlobals()
  })

  it("a hand-off without the grant hint offers the deposit only", async () => {
    await render("/claim/taga?entry=passkey&fee=waived&src=campaign")
    expect(container.textContent).toContain("Register @taga")
    expect(container.textContent).toContain("fee is waived")
    expect(container.textContent).not.toContain("enter first")
    expect(button("I'll do this later")).toBeUndefined()
    expect(buttons().some((b) => b.textContent?.startsWith("Deposit"))).toBe(true)
  })

  it("a granted hand-off that declines the deposit enters, with the grant cached for the identity", async () => {
    answerAdmission({ status: "granted" })
    await render(HANDOFF)
    expect(container.textContent).toContain("enter first")
    await click("I'll do this later")
    expect(container.textContent).toContain("all-set")
    expect(loadWalletIdentity()).toMatchObject({
      handle: "taga",
      address: L2_ADDRESS,
      pending: true,
    })
    expect(hasWalletEntry()).toBe(true)
  })

  it("a queued verdict spends the offer: no identity, the line note, no re-offer", async () => {
    answerAdmission({ status: "queued", queuePosition: 12 })
    await render(HANDOFF)
    await click("I'll do this later")
    expect(loadWalletIdentity()).toBeNull()
    expect(hasCachedAdmission()).toBe(false)
    expect(container.textContent).toContain("#12 in line")
    expect(container.textContent).toContain("fee is waived")
    expect(container.textContent).not.toContain("enter now and deposit")
    expect(button("Enter now, deposit later")).toBeUndefined()
  })

  it("an unreachable campaign spends the offer the same way", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline")
      }),
    )
    await render(HANDOFF)
    await click("I'll do this later")
    expect(loadWalletIdentity()).toBeNull()
    expect(button("Enter now, deposit later")).toBeUndefined()
  })

  it("a reloaded waived record without the hint keeps the deposit and drops the offer", async () => {
    await seedWaivedRecord()
    await render()
    expect(container.textContent).toContain("fee is waived")
    expect(container.textContent).not.toContain("enter now and deposit")
    expect(button("Enter now, deposit later")).toBeUndefined()
    expect(checkControl()).toBeTruthy()
  })

  it("a reloaded waived record under the hint verifies with the passkey before it enters", async () => {
    await seedWaivedRecord()
    answerAdmission({ status: "granted" })
    await render("/claim/taga?access=granted&cred=c1&pk=ab")
    await click("Enter now, deposit later")
    expect(h.reusePasskeyAccount).toHaveBeenCalledWith(h.aztec.obsidionWallet, L2_ADDRESS, {
      credentialId: "c1",
      pubkeyHex: "ab",
    })
    expect(loadWalletIdentity()).toMatchObject({ handle: "taga", pending: true })
    expect(hasWalletEntry()).toBe(true)
    expect(container.textContent).toContain("all-set")
  })

  it("a reloaded record under the hint that is still queued keeps the deposit and drops the offer", async () => {
    await seedWaivedRecord()
    answerAdmission({ status: "queued", queuePosition: 3 })
    await render("/claim/taga?access=granted&cred=c1&pk=ab")
    await click("Enter now, deposit later")
    expect(loadWalletIdentity()).toBeNull()
    expect(container.textContent).toContain("#3 in line")
    expect(button("Enter now, deposit later")).toBeUndefined()
  })

  it("a hinted reload over a record for another tag enters on the record's tag, not the URL's", async () => {
    await seedWaivedRecord()
    answerAdmission({ status: "granted" })
    await render("/claim/other?access=granted&cred=c1&pk=ab")
    await click("Enter now, deposit later")
    expect(loadWalletIdentity()).toMatchObject({
      handle: "taga",
      address: L2_ADDRESS,
      pending: true,
    })
  })

  it("the invitation page hides nameless entry when the gate is on", async () => {
    h.useRealLandingStep = true
    await render("/claim")
    expect(button("Enter without one")).toBeUndefined()
  })

  it("the invitation page offers nameless entry when the gate is off", async () => {
    h.useRealLandingStep = true
    h.config = { ...gateOffConfig, campaignUrl: undefined } as typeof h.config
    await render("/claim")
    expect(button("Enter without one")).toBeTruthy()
  })
})
