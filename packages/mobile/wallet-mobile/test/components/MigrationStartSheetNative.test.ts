// startSheetStep — the pure pitch/explainer/signing/retry mapping.
import { describe, expect, it, vi } from "vitest"

vi.mock("../../modules/native-ui", () => ({ NativeMigrationStartSheetView: () => null }))

import { startSheetStep } from "../../src/components/MigrationStartSheetNative"
import type { MigrationSurface } from "../../src/migration/migrationSurface"

const surface = (over: Partial<MigrationSurface> = {}): MigrationSurface => ({
  banner: null,
  sheet: null,
  toast: null,
  card: null,
  ...over,
})

describe("startSheetStep", () => {
  it("retry → signing → closed, provided Continue retires the pitch", () => {
    // Banner tap opens the sheet over the pending affordance.
    expect(startSheetStep(true, surface({ banner: "address-pending" }))).toBe("retry")
    // Continue closes the pitch and runs the update; signing is pitch-independent.
    expect(startSheetStep(false, surface({ sheet: "signing" }))).toBe("signing")
    // Update landed, surface cleared: the sheet closes instead of falling back to pitch.
    expect(startSheetStep(false, surface())).toBeNull()
    // A lingering pitchVisible would resurrect the pitch — the state Continue must retire.
    expect(startSheetStep(true, surface())).toBe("pitch")
  })

  it("provider-owned sheet states win regardless of pitch visibility", () => {
    expect(startSheetStep(true, surface({ sheet: "prompt" }))).toBe("explainer")
    expect(startSheetStep(true, surface({ sheet: "signing" }))).toBe("signing")
    expect(startSheetStep(false, surface({ banner: "address-pending" }))).toBeNull()
  })
})
