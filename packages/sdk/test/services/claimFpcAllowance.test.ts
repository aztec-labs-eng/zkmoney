/**
 * The ClaimFPC allowance read. An instance with `get_subscription_summary` reports the contract's own
 * verdict at its anchor block; an older one reports only existence, stored uses and the rail's
 * config, so a stored zero stays ambiguous there. The artifact passed in decides which, because the
 * PXE can only run the utilities of the class actually deployed.
 */
import { readFile } from "node:fs/promises"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"

const { simulate, calls } = vi.hoisted(() => ({
  simulate: new Map<string, () => unknown>(),
  calls: [] as { name: string; args: unknown[]; from: unknown }[],
}))

vi.mock("@aztec/aztec.js/contracts", () => ({
  Contract: {
    at: () => ({
      methods: new Proxy(
        {},
        {
          get:
            (_target, name: string) =>
            (...args: unknown[]) => ({
              simulate: async ({ from }: { from: unknown }) => {
                calls.push({ name, args, from })
                const answer = simulate.get(name)
                if (!answer) throw new Error(`unexpected utility ${name}`)
                return { result: answer() }
              },
            }),
        },
      ),
    }),
  },
}))

const { claimFpcHasAllowanceSummary, readClaimFpcAllowance } = await import(
  "../../src/services/claimFpcAllowance.js"
)

const FPC = AztecAddress.fromStringUnsafe(`0x${"0f".repeat(32)}`)
const USER = AztecAddress.fromStringUnsafe(`0x${"05".repeat(32)}`)
const wallet = {} as never

const artifactWith = (...names: string[]) =>
  ({ functions: names.map((name) => ({ name })) } as unknown as ContractArtifact)

const summaryArtifact = artifactWith("sponsor", "get_subscription_summary", "get_config")
const legacyArtifact = artifactWith(
  "sponsor",
  "has_subscription",
  "get_subscription_uses",
  "get_config",
)

const summary = (overrides: Record<string, unknown> = {}) => ({
  notes: 1n,
  uses: 0n,
  next_uses: 0n,
  next_refilled_at: 1_000n,
  renews_at: 87_400n,
  spendable: false,
  available: 0n,
  max_tx: 100n,
  refill_period: 86_400n,
  anchor_timestamp: 50_000n,
  anchor_block: 42n,
  ...overrides,
})

const railConfig = (rails: { max_tx: bigint; refill_period: bigint }[]) => ({
  rails: rails.map((rail) => ({ gate_selector: 1n, policy_root: 0n, ...rail })),
})

describe("readClaimFpcAllowance", () => {
  beforeEach(() => {
    simulate.clear()
    calls.length = 0
  })

  it("reads the summary at the owner's scope when the instance has it", async () => {
    simulate.set("get_subscription_summary", () => summary())
    const allowance = await readClaimFpcAllowance(wallet, FPC, summaryArtifact, USER, 1)
    expect(calls).toEqual([{ name: "get_subscription_summary", args: [USER, 1], from: USER }])
    expect(allowance).toEqual({
      source: "summary",
      subscribed: true,
      uses: 0,
      maxTx: 100,
      refillPeriod: 86_400,
      nextUses: 0,
      renewsAt: 87_400,
      spendable: false,
      available: 0,
      anchor: { blockNumber: 42, timestamp: 50_000 },
    })
  })

  it("keeps a renewable zero spendable, as the contract reports it", async () => {
    simulate.set("get_subscription_summary", () =>
      summary({ anchor_timestamp: 87_400n, spendable: true, available: 100n }),
    )
    const allowance = await readClaimFpcAllowance(wallet, FPC, summaryArtifact, USER, 1)
    expect(allowance).toMatchObject({ uses: 0, spendable: true, available: 100, renewsAt: 87_400 })
  })

  it("reports no subscription and no renewal before the first note", async () => {
    simulate.set("get_subscription_summary", () =>
      summary({ notes: 0n, next_refilled_at: 0n, renews_at: 0n }),
    )
    const allowance = await readClaimFpcAllowance(wallet, FPC, summaryArtifact, USER, 1)
    expect(allowance.subscribed).toBe(false)
    expect(allowance).not.toHaveProperty("renewsAt")
  })

  it("reports no renewal time on a rail that never renews", async () => {
    simulate.set("get_subscription_summary", () =>
      summary({ renews_at: 0n, refill_period: 0n, max_tx: 1n }),
    )
    const allowance = await readClaimFpcAllowance(wallet, FPC, summaryArtifact, USER, 0)
    expect(allowance).toMatchObject({ source: "summary", refillPeriod: 0, spendable: false })
    expect(allowance).not.toHaveProperty("renewsAt")
  })

  it("falls back to existence, uses and the rail's config on an older instance", async () => {
    simulate.set("has_subscription", () => true)
    simulate.set("get_subscription_uses", () => 0n)
    simulate.set("get_config", () =>
      railConfig([
        { max_tx: 1n, refill_period: 0n },
        { max_tx: 100n, refill_period: 86_400n },
      ]),
    )
    const allowance = await readClaimFpcAllowance(wallet, FPC, legacyArtifact, USER, 1)
    expect(calls.map((call) => call.name).sort()).toEqual([
      "get_config",
      "get_subscription_uses",
      "has_subscription",
    ])
    expect(calls.every((call) => call.from === USER)).toBe(true)
    expect(allowance).toEqual({
      source: "legacy",
      subscribed: true,
      uses: 0,
      maxTx: 100,
      refillPeriod: 86_400,
    })
  })

  it("refuses a rail the instance's config does not carry", async () => {
    simulate.set("has_subscription", () => false)
    simulate.set("get_subscription_uses", () => 0n)
    simulate.set("get_config", () => railConfig([{ max_tx: 1n, refill_period: 0n }]))
    await expect(readClaimFpcAllowance(wallet, FPC, legacyArtifact, USER, 3)).rejects.toThrow(
      /has no rail 3/,
    )
  })
})

describe("claimFpcHasAllowanceSummary", () => {
  it("is true for the compiled ClaimFPC artifact", async () => {
    const json = await readFile(
      new URL(
        "../../../contracts/src/artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json",
        import.meta.url,
      ),
      "utf8",
    )
    const artifact = loadContractArtifact(JSON.parse(json) as NoirCompiledContract)
    expect(claimFpcHasAllowanceSummary(artifact)).toBe(true)
  })

  it("is false for an artifact without the utility", () => {
    expect(claimFpcHasAllowanceSummary(legacyArtifact)).toBe(false)
  })
})
