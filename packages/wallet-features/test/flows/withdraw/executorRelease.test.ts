/**
 * The release check of a late withdrawal on the `MultiStepExecutor`: what its exit sheet reads of
 * each state, and which services a check waits on.
 */
import { createPace } from "@obsidion/core/cadence"
import {
  memoryStore,
  queries,
  WalletError,
  type QueryState,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import type { Hex } from "viem"
import { describe, expect, it } from "vitest"
import {
  executorReleases,
  executorReleaseState,
  type ExecutorRelease,
} from "../../../src/flows/withdraw/swapRecovery"

const record = (patch: Partial<WithdrawalRecord> = {}) =>
  ({
    localId: "wdraw_1",
    recipient: `0x${"dd".repeat(20)}`,
    amount: "210",
    tokenSymbol: "DAI",
    phase: "finalizing_l1",
    startTime: Date.now(),
    ...patch,
  } as WithdrawalRecord)

describe("executorReleaseState", () => {
  it.each<[string, QueryState<boolean>, ExecutorRelease]>([
    ["unread", { status: "pending", refreshing: false }, "checking"],
    ["runs", { status: "ready", value: true, refreshing: false }, "runs"],
    ["reverts", { status: "ready", value: false, refreshing: false }, "reverts"],
    ["failed", { status: "failed", error: new Error("rpc"), refreshing: false }, "unknown"],
    // A sheet that opens again reads afresh, and never shows the last sheet's answer.
    ["read again", { status: "ready", value: false, refreshing: true }, "checking"],
    [
      "read again and failed",
      { status: "ready", value: false, refreshing: false, error: new Error("rpc") },
      "unknown",
    ],
  ])("reads a check that is %s", (_, check, shown) => {
    expect(executorReleaseState(record(), check)).toBe(shown)
  })

  it.each(["done", "bridging", "recovered", "failed"] as const)(
    "has no release left once the record is %s",
    (phase) => {
      const runs: QueryState<boolean> = { status: "ready", value: true, refreshing: false }
      expect(executorReleaseState(record({ phase }), runs)).toBe("gone")
    },
  )
})

describe("executorReleases", () => {
  // A locked account fails its service; the wallet stays built.
  const locked = new Error("locked")
  const releases = executorReleases(
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
    {
      wallet: memoryStore({ status: "ready", value: {} }).readonly,
      account: memoryStore({ status: "failed", error: locked }).readonly,
      withdrawals: { get: async () => undefined },
      chain: {},
    } as unknown as Parameters<typeof executorReleases>[1],
  )

  it("checks a record that kept its finalization request without the account", async () => {
    const kept = record({ finalizationRequest: `0x${"fe".repeat(32)}` as Hex })
    // The load ran: it found no stored record, past the account it needs none of.
    const refused = await releases(kept)
      .read()
      .catch((e: unknown) => e)
    expect((refused as WalletError).code).toBe("withdraw.detailsUnstored")
  })

  it("waits on the account for a record that must rebuild its release from it", async () => {
    await expect(releases(record()).read()).rejects.toBe(locked)
  })
})
