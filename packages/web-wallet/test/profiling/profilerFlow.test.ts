import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { ContractServiceFactory, ObsidionWallet } from "@obsidion/sdk"
import { createPageWallet } from "@obsidion/front-core"
import { Profiler, openProfilerFlow } from "../../src/profiling"
import type { WebWalletConfig } from "../../src/config/env"
import { sandboxConfig } from "../support/seedBootConfig"

/** A wallet as the page's PXE boot hands one over: methods on its prototype, a PXE to stop. */
class FakeWallet {
  readonly pxe = { stop: async () => {} }
  async getAddress() {
    return "0xabc"
  }
}

/** The page's real wallet Service, over a boot that builds a new wallet on each build. */
function openPage() {
  const built: FakeWallet[] = []
  const page = createPageWallet({ contractService: {} as ContractServiceFactory })
  page.openWallet(async () => {
    const wallet = new FakeWallet()
    built.push(wallet)
    return wallet as unknown as ObsidionWallet
  })
  return { page, built }
}

/** The suite's profiler, as the panel builds one for its page. */
const profiler = new Profiler()
let config: WebWalletConfig

/** The panel's flow over `page`, started as a mounted screen starts it. */
function startFlow(page: ReturnType<typeof createPageWallet>, signal: AbortSignal) {
  openProfilerFlow({ profiler, config, wallet: page.wallet }).start(signal)
}

/** One recording's spans, as name and category. */
async function spans(run: () => Promise<unknown>) {
  profiler.start("test")
  await run()
  return profiler.stop().records.map((r) => [r.name, r.category])
}

beforeAll(async () => {
  config = await sandboxConfig()
  window.fetch = async () => new Response("{}")
})
afterAll(async () => {
  await profiler.install(config)
  profiler.uninstall()
})

describe("openProfilerFlow", () => {
  it("installs the interceptors once and parks the profiler, through a StrictMode replay", async () => {
    const { page } = openPage()
    const replayed = new AbortController()
    startFlow(page, replayed.signal)
    replayed.abort()
    startFlow(page, new AbortController().signal)

    expect((window as unknown as { __profiler?: Profiler }).__profiler).toBe(profiler)
    const call = () =>
      fetch("http://node/", {
        method: "POST",
        body: JSON.stringify({ method: "node_getBlockNumber" }),
      })
    expect(await spans(call)).toEqual([["node_getBlockNumber", "rpc"]])
  })

  it("wraps the wallet once the page builds it, and never asks for it", async () => {
    const { page, built } = openPage()
    startFlow(page, new AbortController().signal)
    expect(page.walletWanted.get()).toBe(false)
    await new Promise((resolve) => setTimeout(resolve))
    expect(page.walletWanted.get()).toBe(false)

    page.wantWallet()
    await page.wallet.ready()
    expect(await spans(() => built[0].getAddress())).toEqual([["getAddress", "wallet"]])
  })

  it("wraps a rebuilt wallet", async () => {
    const { page, built } = openPage()
    startFlow(page, new AbortController().signal)
    page.wantWallet()
    await page.wallet.ready()

    page.wallet.retry()
    await page.wallet.ready()
    expect(built).toHaveLength(2)
    expect(await spans(() => built[1].getAddress())).toEqual([["getAddress", "wallet"]])
  })

  it("stops following the wallet once the panel goes", async () => {
    const { page, built } = openPage()
    const shown = new AbortController()
    startFlow(page, shown.signal)
    page.wantWallet()
    await page.wallet.ready()

    shown.abort()
    page.wallet.retry()
    await page.wallet.ready()
    expect(built).toHaveLength(2)
    expect(await spans(() => built[1].getAddress())).toEqual([])
  })
})
