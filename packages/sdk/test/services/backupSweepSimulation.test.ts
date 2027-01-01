/** A rotation's sweep run as the RelayExecutor calls it, over a chain that answers the simulation. */
import { describe, expect, it, vi } from "vitest"
import { numberToHex, type Address, type Hex, type StateOverride } from "viem"
import { mappingSlot } from "../../src/oxide/holdings/balanceSlot.js"
import {
  RevertingSweepError,
  simulateBackupSweep,
} from "../../src/services/backupSweepSimulation.js"

const addr = (tag: string) => `0x${tag.padStart(40, "0")}` as Address
const RELAY_EXECUTOR = addr("e0")
const FACTORY = addr("fac")
const TOKEN = addr("70")
const SIPA = addr("51a")
const TOKEN_SLOT = 2n
const FUNDING = 3n * 10n ** 18n
const CALL = { to: FACTORY, data: "0xabcdef" as Hex }

interface SimulatedBlock {
  stateOverrides: StateOverride
  calls: { account: Address; to: Address; data: Hex }[]
}

/** A chain whose token keeps balances at `TOKEN_SLOT`, and whose simulation runs or reverts the sweep. */
function fakeClient(reverts = false) {
  return {
    readContract: vi.fn(
      async ({
        functionName,
        args,
        stateOverride,
      }: {
        functionName: string
        args?: readonly unknown[]
        stateOverride?: StateOverride
      }) => {
        if (functionName !== "balanceOf") throw new Error(`unexpected read ${functionName}`)
        const wanted = mappingSlot(args![0] as Address, TOKEN_SLOT)
        const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
        return hit ? BigInt(hit.value) : 0n
      },
    ),
    simulateBlocks: vi.fn(async (_request: { blocks: SimulatedBlock[] }) => [
      {
        calls: [
          reverts
            ? { status: "failure", error: new Error("SIPA__SweepBelowCharges"), gasUsed: 0n }
            : { status: "success", gasUsed: 500_000n, data: "0x", logs: [] },
        ],
      },
    ]),
  }
}

const simulate = (client: ReturnType<typeof fakeClient>) =>
  simulateBackupSweep(client as unknown as Parameters<typeof simulateBackupSweep>[0], {
    call: CALL,
    relayExecutor: RELAY_EXECUTOR,
    sipa: SIPA,
    token: TOKEN,
    funding: FUNDING,
  })

describe("simulateBackupSweep", () => {
  it("runs the sweep once, from the RelayExecutor, over the funded SIPA", async () => {
    const client = fakeClient()

    await simulate(client)

    expect(client.simulateBlocks).toHaveBeenCalledOnce()
    const [block] = client.simulateBlocks.mock.calls[0]![0].blocks
    expect(block!.calls).toEqual([{ account: RELAY_EXECUTOR, ...CALL }])
    expect(block!.stateOverrides).toEqual([
      {
        address: TOKEN,
        stateDiff: [
          { slot: mappingSlot(SIPA, TOKEN_SLOT), value: numberToHex(FUNDING, { size: 32 }) },
        ],
      },
    ])
  })

  it("refuses a sweep that reverts as a reverting sweep", async () => {
    const run = simulate(fakeClient(true))
    await expect(run).rejects.toThrow(/does not run: SIPA__SweepBelowCharges/)
    await expect(run).rejects.toBeInstanceOf(RevertingSweepError)
  })
})
