/**
 * What moving funds costs is read off the new deployment: its deposit fee as the relayer sweeps the
 * arrival in. The tip is the burn's own.
 */
import { describe, expect, it, vi } from "vitest"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"

const h = vi.hoisted(() => ({ implementation: vi.fn(), depositFee: vi.fn() }))

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  l1PublicClient: () => ({}),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  depositSipaImplementation: h.implementation,
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  readDepositFee: h.depositFee,
}))

const { loadMigrationFee, migrationAmounts } = await import(
  "../src/features/migration/migrationFee"
)

const E18 = 10n ** 18n
const tuple = (portal: string) => ({ portal, sipaFactory: `${portal}-factory` } as never)

describe("loadMigrationFee", () => {
  it("takes the new deployment's deposit fee", async () => {
    h.implementation.mockResolvedValue("0ximpl")
    h.depositFee.mockResolvedValue(25n * 10n ** 16n)

    const fee = await loadMigrationFee(tuple("0xnew"))

    expect(h.implementation).toHaveBeenCalledWith({}, "0xnew-factory", "0xnew")
    expect(h.depositFee).toHaveBeenCalledWith({}, "0ximpl")
    expect(fee).toEqual({
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      arrivalFee: (25n * 10n ** 16n).toString(),
    })
    expect(
      migrationAmounts({ amount: "85", rawAmount: (85n * E18).toString(), ...fee })?.netDisplay,
    ).toBe("84.65")
  })

  it("prices nothing while a fee is missing", () => {
    expect(migrationAmounts({ amount: "85", relayerTip: "1" })).toBeUndefined()
  })
})
