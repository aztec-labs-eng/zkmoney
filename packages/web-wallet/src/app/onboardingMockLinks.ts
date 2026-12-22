import type { PhoneReach, SheetReopen } from "@obsidion/passkey-web"

export const MOCK_BROWSERS = [
  "mac-chrome",
  "mac-safari",
  "windows-chrome",
  "linux-firefox",
] as const
export type MockBrowser = (typeof MOCK_BROWSERS)[number]
export const MOCK_REACHES: readonly PhoneReach[] = ["ok", "no-hybrid", "below-floor"]
export const MOCK_REOPENS: readonly SheetReopen[] = ["unfinished", "blocked", "blocked-again"]

export interface OnboardingMockLink {
  label: string
  href: string
}

export function onboardingMockLinks<Name extends string>(
  names: readonly Name[],
): Record<Name, OnboardingMockLink[]> {
  const href = (mock: string, extra = "") =>
    `${mock.startsWith("draft") ? "/" : "/claim"}?demo=onboarding&handle=demo&mock=${mock}${extra}`
  const sheet = [
    ...[...MOCK_BROWSERS, "phone"].map((browser) => ({
      label: browser,
      href: href("passkey", `&browser=${browser}`),
    })),
    ...MOCK_REACHES.map((reach) => ({
      label: `reach ${reach}`,
      href: href("passkey", `&browser=mac-chrome&reach=${reach}`),
    })),
    ...MOCK_REOPENS.map((reopened) => ({
      label: `reopened ${reopened}`,
      href: href("passkey", `&browser=mac-chrome&reopened=${reopened}`),
    })),
  ]
  const links = (mock: string) => [
    { label: mock === "passkey" ? "this browser" : mock, href: href(mock) },
    ...(mock === "passkey" ? sheet : []),
  ]
  return Object.fromEntries(names.map((mock) => [mock, links(mock)])) as Record<
    Name,
    OnboardingMockLink[]
  >
}
