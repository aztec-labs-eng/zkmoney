import { describe, expect, it } from "vitest"
import type { Step } from "@oxide/l1-contracts/multi_step/index.js"
import type { PublicClient } from "viem"
import { erc4626Reader, erc4626Terms } from "../../../src/oxide/holdings/terms/erc4626.js"
import { ERC4626_ADAPTER, MULTI_STEP, USDS, USDS_VAULT, VAULT } from "./holdingFixtures.js"

const client = (read: (functionName: string) => unknown) =>
  ({
    readContract: async ({ functionName }: { functionName: string }) => read(functionName),
  } as unknown as PublicClient)

const shape = (steps: Step[]) =>
  steps.map((step) => [step.adapter, step.fn, step.in, step.out, step.minOut])

describe("erc4626Terms", () => {
  it("deposits the vault's asset moving in and redeems its shares moving out", () => {
    const terms = erc4626Terms.bind(
      client(() => undefined),
      USDS_VAULT,
      MULTI_STEP,
    )
    expect({ in: shape(terms.steps("in", 7n)), out: shape(terms.steps("out", 8n)) }).toEqual({
      in: [[ERC4626_ADAPTER, "erc4626Deposit", USDS, VAULT, 7n]],
      out: [[ERC4626_ADAPTER, "erc4626Redeem", VAULT, USDS, 8n]],
    })
  })

  it("reads a run's figure from the vault's last event before the deposit, in its tx only", async () => {
    const TX = `0x${"a1".repeat(32)}` as const
    const deposit = { txHash: TX, logIndex: 5, blockNumber: 9n, amount: 1n }
    const log = (transactionHash: string, logIndex: number, assets: bigint) => ({
      transactionHash,
      logIndex,
      args: { assets },
    })
    const runs = (logs: ReturnType<typeof log>[]) =>
      ({ getContractEvents: async () => logs } as unknown as PublicClient)
    const { ran } = erc4626Terms.bind(
      client(() => undefined),
      USDS_VAULT,
      MULTI_STEP,
    )
    const logs = [
      log(TX, 2, 3n),
      log(TX, 4, 7n),
      log(TX, 6, 11n),
      log(`0x${"b2".repeat(32)}`, 1, 13n),
    ]
    expect(await ran(runs(logs), "in", deposit)).toBe(7n)
    await expect(ran(runs([]), "out", deposit)).rejects.toMatchObject({ code: "move.routeUnread" })
  })
})

describe("erc4626Reader", () => {
  it("reads a vault's previews and rate", async () => {
    const answers: Record<string, bigint> = {
      previewDeposit: 3n,
      previewRedeem: 4n,
      convertToAssets: 5n,
    }
    const vault = erc4626Reader(
      client((fn) => answers[fn]),
      VAULT,
    )
    expect([
      await vault.previewDeposit(10n),
      await vault.previewRedeem(10n),
      await vault.convertToAssets(10n),
    ]).toEqual([3n, 4n, 5n])
  })
})
