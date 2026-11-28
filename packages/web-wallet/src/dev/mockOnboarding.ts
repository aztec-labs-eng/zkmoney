import { parseUnits } from "viem"
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import {
  BackupPasskeyRefusedError,
  currentUserAgentInfoSync,
  laptopCreationFor,
  NoPrfError,
  type LaptopCreation,
  type PhoneReach,
  type SheetReopen,
  type UserAgentInfo,
} from "@obsidion/passkey-web"
import type { OnboardingMock as SignupMock } from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import type { BrowserPasskey } from "../platform/browserPlatform"
import type { PastUserVerified } from "@obsidion/wallet-features/registration/pastUser"

type OnboardingMock = SignupMock<BrowserPasskey>

/**
 * Dev-only `?mock=<state>&handle=<tag>` on /claim: opens a signup step directly (the -ing forms hold
 * the spinner) and fakes every backend op (passkey, claim) so the UI can be iterated without
 * services.
 *
 * - `terms`: the card the passkey starts from. `create`: the same card once the passkey step is
 *   open. `creating`: its spinner. `refused`: a refused passkey's card.
 * - `passkey`: the laptop sheet that picks where the passkey lives, as this browser's probes answer
 *   it; `&browser=mac-chrome|mac-safari|windows-chrome|linux-firefox|phone` stands in another
 *   browser's, `&reach=ok|no-hybrid|below-floor` its phone reach, and
 *   `&reopened=unfinished|blocked|blocked-again` the line a sheet re-opens with.
 * - `ready`, `ready-poor`: "Your passkey is ready" for a synced passkey and for one on a single
 *   device; both keep Back, as a passkey not yet saved to an account does. `backup`: the backup
 *   picker; `backup-adding` while the backup is made; `backup-refused`: a backup in the sign-up
 *   passkey's own manager. `account-ready`: both passkeys. `draft` (on `/`, not /claim): Home's
 *   drawn tag with the passkey made and no backup yet; its "Add backup" needs
 *   `VITE_BACKUP_PASSKEY_SIGNUP=true`, which the UI capture server sets itself. `draft-verified`:
 *   the same Home after a past user's old wallet checked out, with the welcome-back banner.
 *   `draft-activating`: the sheet Activate holds while the account is made and the claim runs.
 * - `claim`, `claiming`: the claim. `deposit`/`deposit-free`/`funded` render the campaign deposit
 *   panel (registration-fee.md Campaign) over a synthetic record and claim, never the real store;
 *   `deposit-expired` is that record past its reservation deadline with no deposit — see
 *   OnboardingScreen's `mockRecord`/`freshClaim` seeding. `&min=<tokens>&fee=<tokens>` set the
 *   schedule the previews quote (18 decimals, with a default per kind below), `&token=DAI|USDC|USDT`
 *   picks the deposit token and `&received=<tokens>` seeds a deposit already at the address.
 *
 * `import.meta.env.DEV` is a build-time literal — production drops this.
 */
const SYNCED = {
  aaguid: "fbfc3007-154e-4ecc-8c0b-6e020557d7bd",
  securityKey: false,
  deviceBound: false,
}
const ON_KEY = { securityKey: true, deviceBound: true }

/** A creation this computer refused for want of key material; the phone is in reach. */
const refused = () =>
  ({
    name: "NoPrfError",
    message: new NoPrfError({ manager: "apple", localManagers: ["gpm"] }).message,
    route: "this-device",
    reach: "ok",
    choice: "computer",
  } as const)

/** A backup in a manager zk.money doesn't admit, as a Chrome profile's. */
const providerRefused = () => ({
  name: "UnsupportedProviderError",
  message: new BackupPasskeyRefusedError("provider", { providerName: "Chrome" }).copy.fix,
})

const MOCKS = {
  "terms": { step: "terms", busy: false },
  "create": { step: "create", busy: false },
  "creating": { step: "create", busy: true },
  "passkey": { step: "create", busy: true },
  "refused": { step: "create", busy: false },
  "claim": { step: "claim", busy: false },
  "claiming": { step: "claim", busy: true },
  "deposit": { step: "pending", busy: false, depositPhase: "awaiting_deposit", free: false },
  "deposit-free": { step: "pending", busy: false, depositPhase: "awaiting_deposit", free: true },
  "deposit-expired": {
    step: "pending",
    busy: false,
    depositPhase: "awaiting_deposit",
    free: false,
    expired: true,
  },
  "funded": { step: "pending", busy: false, depositPhase: "funded", free: false },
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
    state: { rootPasskey: SYNCED, backupRefused: true },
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
} as const

/** The browsers `&browser=` stands in, as their user-agent and Client Hints claim them. */
const BROWSERS: Record<string, UserAgentInfo> = {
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
const REACHES: readonly PhoneReach[] = ["ok", "no-hybrid", "below-floor"]
const REOPENS: readonly SheetReopen[] = ["unfinished", "blocked", "blocked-again"]

/** The sheet `passkey` shows: this browser's probes, unless the query names others. */
function mockSheet(q: URLSearchParams): NonNullable<OnboardingMock["sheet"]> {
  const browser = q.get("browser")
  const reach = REACHES.find((r) => r === q.get("reach"))
  const reopened = REOPENS.find((r) => r === q.get("reopened"))
  const probes =
    browser || reach
      ? {
          reach: reach ?? "ok",
          creation:
            browser === "phone"
              ? PHONE_ONLY
              : laptopCreationFor(BROWSERS[browser ?? ""] ?? currentUserAgentInfoSync()),
        }
      : {}
  return { ...probes, ...(reopened && { reopened }) }
}

const TOKENS = ["DAI", "USDC", "USDT"] as const

/** The old wallet `draft-verified` seeds as checked out; its proof is never sent. */
export const DEMO_PAST_USER: PastUserVerified = {
  account: "0x1111111111111111111111111111111111111111",
  proof: "0x",
  publicInputs: ["0x", "0x", "0x", "0x"],
}

export type OnboardingMockName = keyof typeof MOCKS
export interface OnboardingMockLink {
  label: string
  href: string
}

/** Each mock's URLs: its own, and for `passkey` one per value of the queries it reads. */
export function onboardingMockLinks(): Record<OnboardingMockName, OnboardingMockLink[]> {
  const href = (mock: string, extra = "") =>
    `${mock.startsWith("draft") ? "/" : "/claim"}?demo=onboarding&handle=demo&mock=${mock}${extra}`
  const sheet = [
    ...[...Object.keys(BROWSERS), "phone"].map((browser) => ({
      label: browser,
      href: href("passkey", `&browser=${browser}`),
    })),
    ...REACHES.map((reach) => ({
      label: `reach ${reach}`,
      href: href("passkey", `&browser=mac-chrome&reach=${reach}`),
    })),
    ...REOPENS.map((reopened) => ({
      label: `reopened ${reopened}`,
      href: href("passkey", `&browser=mac-chrome&reopened=${reopened}`),
    })),
  ]
  const links = (mock: string) => [
    { label: mock === "passkey" ? "this browser" : mock, href: href(mock) },
    ...(mock === "passkey" ? sheet : []),
  ]
  return Object.fromEntries(Object.keys(MOCKS).map((mock) => [mock, links(mock)])) as Record<
    OnboardingMockName,
    OnboardingMockLink[]
  >
}

export function mockOnboarding(): OnboardingMock | null {
  if (!import.meta.env.DEV || typeof window === "undefined") return null
  const q = new URLSearchParams(window.location.search)
  const name = q.get("mock")
  const mock = MOCKS[name as keyof typeof MOCKS]
  if (!mock) return null
  const token = (q.get("token") ?? "").toUpperCase()
  const received = q.get("received")
  const earned = "free" in mock && mock.free
  const schedule = REGISTRATION_SCHEDULE_DEFAULTS[earned ? "earned_tag" : "standard"]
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
