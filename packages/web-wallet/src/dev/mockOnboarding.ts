import { parseUnits } from "viem"

/**
 * Dev-only `?mock=create|creating|claim|claiming|carousel|deposit|deposit-free|deposit-wrong-chain|deposit-expired|funded&handle=<tag>`
 * on /claim: opens the onboarding modals directly (the -ing forms hold the spinner) and fakes every
 * backend op (passkey, claim) so the UI can be iterated without services. `deposit`/`deposit-free`/
 * `funded` render the campaign deposit panel (registration-fee.md Campaign) over a synthetic record
 * and claim, never the real store; `deposit-wrong-chain` is that record started on another L1 chain
 * and `deposit-expired` one whose reservation deadline has passed with no deposit — see OnboardingScreen's `mockRecord`/`freshClaim` seeding;
 * `&min=<tokens>&fee=<tokens>` sets the quoted amounts (defaults 5 and 10, 18 decimals; a free
 * preview's fee defaults to the 0.5 relayer cut).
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
  "deposit-wrong-chain": {
    step: "pending",
    busy: false,
    depositPhase: "awaiting_deposit",
    free: false,
    wrongChain: true,
  },
  "deposit-expired": {
    step: "pending",
    busy: false,
    depositPhase: "awaiting_deposit",
    free: false,
    expired: true,
  },
  "funded": { step: "pending", busy: false, depositPhase: "funded", free: false },
} as const

export function mockOnboarding(): {
  step: "create" | "claim" | "carousel" | "pending"
  busy: boolean
  handle: string
  /** Set only for the deposit-panel previews; seeds a synthetic record instead of hitting the chain. */
  depositPhase?: "awaiting_deposit" | "funded"
  free?: boolean
  /** The synthetic record's chain differs from the wallet's, so the pending step shows the wrong-network state. */
  wrongChain?: boolean
  /** The synthetic claim's deadline is already past, so the pending step shows the lapsed reservation. */
  expired?: boolean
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
    fee: parseUnits(q.get("fee") ?? ("free" in mock && mock.free ? "0.5" : "10"), 18),
  }
}
