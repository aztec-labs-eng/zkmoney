// @vitest-environment jsdom
/**
 * `retry` reaches `runAddressUpdate` without going through `drive`'s runningRef, and the only other
 * gate is React state — stale for every tap in the same tick. Two taps must sponsor one UserOp.
 */

import React from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import type { MigrationFlowValue } from "../../src/migration/useMigrationFlow"

const store = new Map<string, string>()
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => void store.set(k, v),
  },
}))

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
}))

// The real module pulls the SDK barrel, which jsdom cannot transform; only the decimals matter.
vi.mock("../../src/wallet/config", () => ({ TOKEN_DECIMALS: 6 }))

vi.mock("@obsidion/front-core", () => ({
  advanceMigration: vi.fn(),
  newMigrationRecord: vi.fn(),
  retryMigrationRecord: (r: unknown) => r,
  MIGRATION_TERMINAL_PHASES: new Set(["done", "failed"]),
}))

const { MigrationFlowProvider } = await import("../../src/migration/MigrationFlowProvider")
const { useMigrationFlow } = await import("../../src/migration/useMigrationFlow")
const { isAddressUpdatePending, setAddressUpdatePending } = await import(
  "../../src/migration/addressUpdatePending"
)

const ACCOUNT = "0xAcc0"

let flow: MigrationFlowValue
function Probe() {
  flow = useMigrationFlow()
  return null
}

describe("post-migration address update", () => {
  beforeEach(() => store.clear())

  it("drops a second tap while the first update is in flight", async () => {
    let release!: () => void
    const update = vi.fn(() => new Promise<void>((resolve) => (release = resolve)))
    await setAddressUpdatePending(ACCOUNT) // a prior attempt left the affordance armed

    await act(async () => {
      render(
        <MigrationFlowProvider
          createSteps={() => null}
          frozenVersion={null}
          updateRegistryAddress={update}
          account={ACCOUNT}
        >
          <Probe />
        </MigrationFlowProvider>,
      )
    })
    expect(flow.phase).toBe("addressUpdatePending")

    // One captured handler, called twice: the double-tap both taps see the same stale closure.
    const retry = flow.retry
    act(() => {
      retry()
      retry()
    })
    expect(update).toHaveBeenCalledTimes(1)

    await act(async () => release())
    expect(update).toHaveBeenCalledTimes(1)
    expect(flow.phase).toBe("idle")
    expect(await isAddressUpdatePending(ACCOUNT)).toBe(false)
  })

  // `drive` awaits runAddressUpdate holding runningRef, so folding the two refs into one would
  // silently stop the post-migration update from ever running.
  it("still runs the update from the migration flow itself", async () => {
    const update = vi.fn(async () => undefined)
    const { advanceMigration, newMigrationRecord } = await import("@obsidion/front-core")
    vi.mocked(newMigrationRecord).mockReturnValue({ phase: "start" } as never)
    vi.mocked(advanceMigration).mockResolvedValue({ phase: "done" } as never)

    await act(async () => {
      render(
        <MigrationFlowProvider
          createSteps={() => ({} as never)}
          frozenVersion={4}
          updateRegistryAddress={update}
          account={ACCOUNT}
        >
          <Probe />
        </MigrationFlowProvider>,
      )
    })

    await act(async () => flow.startMigration())
    expect(update).toHaveBeenCalledTimes(1)
  })
})
