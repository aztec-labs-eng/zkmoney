/** The SIPA factory's implementations as the wallet reads them. */
import { describe, expect, it, vi } from "vitest"
import { SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"
import { createPublicClient, custom, type Address, type PublicClient } from "viem"
import { readBlessedImplementations } from "../../../src/services/sipa/sipaIntents.js"
import { getLogs, type LogFilter } from "../../utils/memoryLogs.js"

const addr = (tag: string) => `0x${tag.padStart(40, "0")}` as Address
const FACTORY = addr("fac")
const IMPL = addr("1491")
const OLD_IMPL = addr("1490")
const DEPOSIT_IMPL = addr("de90")
const ZERO = addr("")
const INTENT_SET = { sipaFactory: FACTORY }

function fakeClient(
  opts: {
    implementation?: Address
    logs?: { implementation: Address; intent: number }[]
  } = {},
) {
  const { implementation = IMPL, logs = [] } = opts
  return {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      if (functionName === "implementationFor" || functionName === "IMPLEMENTATION")
        return implementation
      throw new Error(`unexpected read ${functionName}`)
    }),
    getBlockNumber: vi.fn(async () => 100n),
    getContractEvents: vi.fn<(request: object) => Promise<{ args: unknown }[]>>(async () =>
      logs.map((args) => ({ args })),
    ),
  }
}

const client = (fake: ReturnType<typeof fakeClient>) => fake as unknown as PublicClient

describe("readBlessedImplementations", () => {
  const logs = [
    { implementation: OLD_IMPL, intent: SipaIntent.AddPasskey },
    { implementation: DEPOSIT_IMPL, intent: SipaIntent.Deposit },
    { implementation: IMPL, intent: SipaIntent.AddPasskey },
    { implementation: ZERO, intent: SipaIntent.AddPasskey },
    { implementation: OLD_IMPL, intent: SipaIntent.AddPasskey },
  ]

  it("lists the current implementation first, then every earlier blessing of the intent, once", async () => {
    const fake = fakeClient({ logs })

    const blessed = await readBlessedImplementations(
      client(fake),
      INTENT_SET,
      SipaIntent.AddPasskey,
    )

    expect(blessed).toEqual([IMPL, OLD_IMPL])
    expect(fake.getContractEvents).toHaveBeenCalledWith({
      address: FACTORY,
      abi: expect.any(Array),
      eventName: "ImplementationBlessed",
      args: { intent: SipaIntent.AddPasskey },
      fromBlock: 0n,
      toBlock: 100n,
    })
  })

  it("reads the whole history first, and the given window when the RPC refuses it", async () => {
    const fake = fakeClient({ logs, implementation: ZERO })
    expect(
      await readBlessedImplementations(client(fake), INTENT_SET, SipaIntent.AddPasskey, 40n),
    ).toEqual([OLD_IMPL, IMPL])
    expect(fake.getContractEvents.mock.calls.map((c) => c[0])).toMatchObject([
      { fromBlock: 0n, toBlock: 100n },
    ])

    fake.getContractEvents.mockRejectedValueOnce(
      new Error("query returned more than 10000 results"),
    )
    expect(
      await readBlessedImplementations(client(fake), INTENT_SET, SipaIntent.AddPasskey, 40n),
    ).toEqual([OLD_IMPL, IMPL])
    expect(fake.getContractEvents.mock.calls.slice(1).map((c) => c[0])).toMatchObject([
      { fromBlock: 0n, toBlock: 100n },
      { fromBlock: 40n, toBlock: 100n },
    ])
  })

  it("names a per-type factory's one implementation", async () => {
    const fake = fakeClient({ logs })
    expect(
      await readBlessedImplementations(
        client(fake),
        { addPasskeySIPAFactory: FACTORY },
        SipaIntent.AddPasskey,
      ),
    ).toEqual([IMPL])
    expect(fake.getContractEvents).not.toHaveBeenCalled()
  })

  // Through a real client: what viem builds from the RPC error decides the verdict.
  describe("on a factory from before the add-passkey intent", () => {
    const over = (failure: unknown) =>
      createPublicClient({
        transport: custom(
          {
            request: async ({ method, params }: { method: string; params?: unknown }) => {
              if (method === "eth_call") throw failure
              if (method === "eth_blockNumber") return "0x64"
              if (method === "eth_getLogs") return getLogs([], (params as [LogFilter])[0])
              throw new Error(`unexpected ${method}`)
            },
          },
          { retryCount: 0 },
        ),
      })
    const read = (
      failure: unknown,
      intent: Parameters<typeof readBlessedImplementations>[2] = SipaIntent.AddPasskey,
    ) => readBlessedImplementations(over(failure), INTENT_SET, intent)
    const PANIC_OVERFLOW = `0x4e487b71${"00".repeat(31)}11`

    it("reads the bare revert of the implementation pointer as no implementation", async () => {
      expect(await read({ code: 3, message: "execution reverted" })).toEqual([])
      expect(await read({ code: 3, message: "execution reverted", data: "0x" })).toEqual([])
    })

    it("propagates every other failure, and the bare revert for another intent", async () => {
      await expect(read({ code: -32603, message: "upstream timeout" })).rejects.toThrow()
      await expect(read({ code: -32603, message: "execution reverted" })).rejects.toThrow()
      await expect(
        read({ code: 3, message: "execution reverted", data: PANIC_OVERFLOW }),
      ).rejects.toThrow()
      await expect(read({ code: -32000, message: "header not found" })).rejects.toThrow()
      await expect(read(new Error("socket hang up"))).rejects.toThrow()
      await expect(
        read({ code: 3, message: "execution reverted" }, SipaIntent.Registration),
      ).rejects.toThrow()
    })
  })
})
