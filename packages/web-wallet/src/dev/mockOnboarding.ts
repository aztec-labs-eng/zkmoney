/**
 * Dev-only `?mock=create|creating|claim|claiming|carousel&handle=<tag>` on /claim: opens the
 * onboarding modals directly (the -ing forms hold the spinner) and fakes every backend op (X
 * sign-in, passkey, claim) so the UI can be iterated without services.
 * `import.meta.env.DEV` is a build-time literal — production drops this.
 */
const MOCKS = {
  create: { step: "create", busy: false },
  creating: { step: "create", busy: true },
  claim: { step: "claim", busy: false },
  claiming: { step: "claim", busy: true },
  carousel: { step: "carousel", busy: false },
} as const

export function mockOnboarding(): {
  step: "create" | "claim" | "carousel"
  busy: boolean
  handle: string
} | null {
  if (!import.meta.env.DEV || typeof window === "undefined") return null
  const q = new URLSearchParams(window.location.search)
  const mock = MOCKS[q.get("mock") as keyof typeof MOCKS]
  if (!mock) return null
  return { ...mock, handle: q.get("handle") ?? "honktheg00se" }
}
