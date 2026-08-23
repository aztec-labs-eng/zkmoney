import { parseUnits } from "viem"

/**
 * Dev-only `?mock=create|creating|claim|claiming|carousel|deposit|deposit-free|funded&handle=<tag>`
 * on /claim: opens the onboarding modals directly (the -ing forms hold the spinner) and fakes every
 * backend op (passkey, claim) so the UI can be iterated without services. `deposit`/`deposit-free`/
 * `funded` render the campaign deposit panel (registration-fee.md Campaign) over a synthetic record
 * and claim, never the real store — see OnboardingScreen's `mockRecord`/`freshClaim` seeding;
 * `&min=<tokens>&fee=<tokens>` sets the quoted amounts (defaults 5 and 10, 18 decimals).
 * `import.meta.env.DEV` is a build-time literal — production drops this.
 */
const MOCKS = {
  "create": { step: "create", busy: false },
  "creating": { step: "create", busy: true },
  "claim": { step: "claim", busy: false },
  "claiming": { step: "claim", busy: true },
  "carousel": { step: "carousel", busy: false },
  "deposit": { step: "pending", busy: false, depositPhase: "awaiting_deposit", free: false },
  "deposit-free": { step: "pending", busy: false, depositPhase: "awaiting_deposit", free: true },
  "funded": { step: "pending", busy: false, depositPhase: "funded", free: false },
} as const

export function mockOnboarding(): {
  step: "create" | "claim" | "carousel" | "pending"
  busy: boolean
  handle: string
  /** Set only for the deposit-panel previews; seeds a synthetic record instead of hitting the chain. */
  depositPhase?: "awaiting_deposit" | "funded"
  free?: boolean
  /** Quoted registration floor + fee for the deposit previews, in base units. */
  minimum: bigint
  fee: bigint
} | null {
  if (!import.meta.env.DEV || typeof window === "undefined") return null
  const q = new URLSearchParams(window.location.search)
  const mock = MOCKS[q.get("mock") as keyof typeof MOCKS]
  if (!mock) return null
  return {
    ...mock,
    handle: q.get("handle") ?? "honktheg00se",
    minimum: parseUnits(q.get("min") ?? "5", 18),
    fee: parseUnits(q.get("fee") ?? "10", 18),
  }
}
