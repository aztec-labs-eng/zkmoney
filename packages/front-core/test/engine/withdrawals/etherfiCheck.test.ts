/** The ether.fi verdict: the factory's top-up registry on Ethereum mainnet and its safe registry on Optimism. */
import { describe, expect, it, vi } from "vitest"
import { getAddress } from "viem"
import {
  checkEtherfiAddress,
  ETHERFI_FACTORY,
  type EtherfiReader,
} from "../../../src/engine/withdrawals/etherfiCheck"

const TARGET = getAddress(`0x${"dd".repeat(20)}`)
const FACTORY = ETHERFI_FACTORY

describe("checkEtherfiAddress", () => {
  const reader = (answer: boolean | Error) => ({
    readContract:
      answer instanceof Error
        ? vi.fn().mockRejectedValue(answer)
        : vi.fn().mockResolvedValue(answer),
  })
  const check = (mainnet: boolean | Error, optimism: boolean | Error) =>
    checkEtherfiAddress(TARGET, {
      mainnet: reader(mainnet),
      optimism: reader(optimism),
      retryDelaysS: [],
    })
  const down = new Error("rpc down")

  it("asks the mainnet factory for a top-up contract and the Optimism factory for a safe", async () => {
    /** A chain whose factory knows TARGET through `known` alone. */
    const registry = (known: string) =>
      ({
        readContract: async (call: { address: string; functionName: string; args: unknown[] }) =>
          call.address === FACTORY && call.functionName === known && call.args[0] === TARGET,
      } as unknown as EtherfiReader)
    const none = registry("")
    await expect(
      checkEtherfiAddress(TARGET, { mainnet: registry("isTopUpContract"), optimism: none }),
    ).resolves.toEqual({ kind: "confirmed" })
    await expect(
      checkEtherfiAddress(TARGET, { mainnet: none, optimism: registry("isEtherFiSafe") }),
    ).resolves.toEqual({ kind: "account" })
  })

  it.each([
    [true, false, "confirmed"],
    [true, down, "confirmed"],
    [false, true, "account"],
    [down, true, "account"],
    [false, false, "rejected"],
    [false, down, "unknown"],
    [down, false, "unknown"],
  ] as const)("mainnet %s, Optimism %s: %s", async (mainnet, optimism, kind) => {
    await expect(check(mainnet, optimism)).resolves.toEqual({ kind })
  })

  it("retries a failed read", async () => {
    const mainnet = { readContract: vi.fn().mockRejectedValueOnce(down).mockResolvedValue(true) }
    const verdict = checkEtherfiAddress(TARGET, {
      mainnet,
      optimism: reader(false),
      retryDelaysS: [0],
    })
    await expect(verdict).resolves.toEqual({ kind: "confirmed" })
    expect(mainnet.readContract).toHaveBeenCalledTimes(2)
  })
})
