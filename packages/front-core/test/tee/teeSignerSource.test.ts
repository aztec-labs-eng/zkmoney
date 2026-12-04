// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import { sepolia } from "viem/chains"
import { createPace } from "@obsidion/core/cadence"
import type { RegisteredTeeSigner } from "@obsidion/sdk"
import { memoryStore, queries } from "../../src/engine"
import { createOxideTeeSignerSource } from "../../src/tee/teeSignerSource"

const PORTAL = "0x10c20f5ec11aa51de97edd0cfb01bfcb11e8fbf3"
const ENCLAVE_URL = "http://enclave/rpc"
const SIGNER = { teeRegistry: { toString: () => "0xregistry" } } as unknown as RegisteredTeeSigner

/**
 * A source over the page's tuple, with `connect` in place of a fleet, and its Reload check, a Query
 * that answers `outOfDate` and counts its loads in `checks`.
 */
function world(
  connect: (url: string, portal: string) => Promise<RegisteredTeeSigner>,
  outOfDate = false,
) {
  const checks = { count: 0 }
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now })
  const check = query<[], boolean>("outOfDate", {
    load: async () => {
      checks.count += 1
      return outOfDate
    },
  })()
  const source = createOxideTeeSignerSource({
    l1RpcUrl: "http://l1.rpc",
    l1Chain: sepolia,
    transformEnclaveUrl: (url) => url.replace("enclave", "fleet"),
    tuple: { read: async () => ({ portal: PORTAL, enclaveUrl: ENCLAVE_URL }) },
    outOfDate: check,
    connect,
  })
  return { source, check, checks }
}

afterEach(() => vi.useRealTimers())

describe("createOxideTeeSignerSource", () => {
  it("connects to the enclave and the portal of the page's tuple", async () => {
    const connect = vi.fn(async () => SIGNER)
    const { source, checks } = world(connect)
    expect(await source.load(new AbortController().signal)).toBe(SIGNER)
    expect(connect).toHaveBeenCalledWith("http://fleet/rpc", PORTAL)
    expect(checks.count).toBe(0)
  })

  it("rethrows a refused connect, and checks for a new tuple at once", async () => {
    const refusal = new Error("not registered")
    const { source, checks } = world(() => Promise.reject(refusal))
    await expect(source.load(new AbortController().signal)).rejects.toBe(refusal)
    expect(checks.count).toBe(1)
  })

  it("fails a connect that hangs past 60 s, and checks for a new tuple", async () => {
    vi.useFakeTimers()
    const { source, checks } = world(() => new Promise(() => {}))
    const load = source.load(new AbortController().signal)
    const failed = expect(load).rejects.toMatchObject({ code: "timeout" })
    await vi.advanceTimersByTimeAsync(60_000)
    await failed
    expect(checks.count).toBe(1)
  })

  it("checks no more once the check has answered true", async () => {
    const refusal = new Error("not registered")
    const { source, check, checks } = world(() => Promise.reject(refusal), true)
    expect(await check.read()).toBe(true)
    await expect(source.load(new AbortController().signal)).rejects.toBe(refusal)
    expect(checks.count).toBe(1)
  })

  it("checks nothing when the service drops the connect", async () => {
    const abort = new AbortController()
    const { source, checks } = world(() => new Promise(() => {}))
    const load = source.load(abort.signal)
    abort.abort()
    await expect(load).rejects.toBeDefined()
    expect(checks.count).toBe(0)
  })
})
