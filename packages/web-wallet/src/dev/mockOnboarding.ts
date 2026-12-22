import { parseUnits } from "viem"
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import {
  backupRefused,
  currentUserAgentInfoSync,
  laptopCreationFor,
  noPrf,
  type LaptopCreation,
  type UserAgentInfo,
} from "@obsidion/passkey-web"
import type { OnboardingMock as SignupMock } from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import type { BrowserPasskey } from "../platform/browserPlatform"
import {
  MOCK_BROWSERS,
  MOCK_REACHES,
  MOCK_REOPENS,
  type MockBrowser,
} from "../app/onboardingMockLinks"
import type { OnboardingMockName } from "../app/devRoutes"
import type { PastUserVerified } from "@obsidion/wallet-features/registration/pastUser"

type OnboardingMock = SignupMock<BrowserPasskey>

const SYNCED = {
  aaguid: "fbfc3007-154e-4ecc-8c0b-6e020557d7bd",
  securityKey: false,
  deviceBound: false,
}
const ON_KEY = { securityKey: true, deviceBound: true }

const refused = () => {
  const { code, data } = noPrf({ manager: "apple", localManagers: ["gpm"] })
  return { code, data, route: "this-device", reach: "ok", choice: "computer" } as const
}

const providerRefused = () => {
  const { code, data } = backupRefused("provider", { providerName: "Chrome" })
  return { code, data }
}

const MOCKS = {
  "terms": { step: "terms", busy: false },
  "create": { step: "create", busy: false },
  "creating": { step: "create", busy: true },
  "passkey": { step: "create", busy: true },
  "refused": { step: "create", busy: false },
  "claim": { step: "claim", busy: false },
  "claiming": { step: "claim", busy: true },
  "funded": { step: "pending", busy: false, depositPhase: "funded" },
  "ready": { step: "ready", busy: false, state: { rootPasskey: SYNCED } },
  "ready-poor": {
    step: "ready",
    busy: false,
    state: { rootPasskey: ON_KEY },
  },
  "backup": { step: "backup", busy: false, state: { rootPasskey: ON_KEY } },
  "backup-adding": {
    step: "backup",
    busy: false,
    state: { rootPasskey: ON_KEY, backupBusy: true },
  },
  "backup-refused": {
    step: "backup",
    busy: false,
    state: { rootPasskey: SYNCED, backupRefused: "same-manager" },
  },
  "backup-too-long": {
    step: "backup",
    busy: false,
    state: { rootPasskey: SYNCED, backupRefused: "credential-too-long" },
  },
  "backup-provider": {
    step: "backup",
    busy: false,
    state: { rootPasskey: SYNCED },
  },
  "draft": { step: "invite", busy: false, state: { rootPasskey: ON_KEY } },
  "draft-verified": { step: "invite", busy: false, state: { rootPasskey: ON_KEY } },
  "draft-activating": {
    step: "create",
    busy: true,
    state: { rootPasskey: ON_KEY, busyPhase: "claim" },
  },
  "account-ready": {
    step: "accountReady",
    busy: false,
    state: { rootPasskey: ON_KEY, backupPasskey: SYNCED },
  },
} as const satisfies Record<OnboardingMockName, unknown>

export const ONBOARDING_MOCK_NAMES = Object.keys(MOCKS) as OnboardingMockName[]

const BROWSERS: Record<MockBrowser, UserAgentInfo> = {
  "mac-chrome": {
    osFamily: "macos",
    osVersionReported: "15.5",
    osVersionFromHints: true,
    platformFromHints: true,
    browserFamily: "chrome",
    browserVersionReported: "141",
    browserFromHints: true,
  },
  "mac-safari": {
    osFamily: "macos",
    osVersionReported: "10.15.7",
    browserFamily: "safari",
    browserVersionReported: "26.4",
  },
  "windows-chrome": {
    osFamily: "windows",
    osVersionReported: "15.0.0",
    osVersionFromHints: true,
    platformFromHints: true,
    browserFamily: "chrome",
    browserVersionReported: "141",
    browserFromHints: true,
  },
  "linux-firefox": {
    osFamily: "linux",
    osVersionReported: "unknown",
    browserFamily: "firefox",
    browserVersionReported: "145",
  },
}
const PHONE_ONLY: LaptopCreation = { local: false, chromeTip: false }

function mockSheet(q: URLSearchParams): NonNullable<OnboardingMock["sheet"]> {
  const browser = q.get("browser")
  const named = MOCK_BROWSERS.find((b) => b === browser)
  const reach = MOCK_REACHES.find((r) => r === q.get("reach"))
  const reopened = MOCK_REOPENS.find((r) => r === q.get("reopened"))
  const probes =
    browser || reach
      ? {
          reach: reach ?? "ok",
          creation:
            browser === "phone"
              ? PHONE_ONLY
              : laptopCreationFor(named ? BROWSERS[named] : currentUserAgentInfoSync()),
        }
      : {}
  return { ...probes, ...(reopened && { reopened }) }
}

const TOKENS = ["DAI", "USDC", "USDT"] as const

export const DEMO_PAST_USER: PastUserVerified = {
  account: "0x1111111111111111111111111111111111111111",
  proof: "0x",
  publicInputs: ["0x", "0x", "0x", "0x"],
}

export function mockOnboarding(): OnboardingMock | null {
  if (!import.meta.env.DEV || typeof window === "undefined") return null
  const q = new URLSearchParams(window.location.search)
  const name = q.get("mock")
  const mock = MOCKS[name as keyof typeof MOCKS]
  if (!mock) return null
  const token = (q.get("token") ?? "").toUpperCase()
  const received = q.get("received")
  const schedule = REGISTRATION_SCHEDULE_DEFAULTS.standard
  return {
    ...mock,
    ...(name === "passkey" && { sheet: mockSheet(q) }),
    ...(name === "refused" && { state: { modalRefusal: refused() } }),
    ...(name === "backup-provider" && {
      state: { rootPasskey: SYNCED, backupRefusal: providerRefused() },
    }),
    handle: q.get("handle") ?? "honktheg00se",
    min: q.get("min") ? parseUnits(q.get("min")!, 18) : schedule.min,
    fee: q.get("fee") ? parseUnits(q.get("fee")!, 18) : schedule.fee,
    tokenSymbol: (TOKENS as readonly string[]).includes(token) ? token : "DAI",
    received: received === null ? undefined : parseUnits(received, 18),
  }
}
