import { WalletError } from "@obsidion/core/errors"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createEngine, type BootedWallet, type Engine } from "../src/app/engine"
import { serve, type PageEntry } from "../src/app/serve"
import type { EngineState } from "../src/protocol"

const ROLLUP = "0xa85233c63b9ee964add6f2cffe00fd84eb32338f"
const BLOCK = 42

const booted = (): BootedWallet => ({
  store: "opfs",
  rollupAddress: ROLLUP,
  blockNumber: () => Promise.resolve(BLOCK),
  stop: () => Promise.resolve(),
})

const facts = { build: "2026-11-11T22:00", network: "sandbox", threads: true }

/** The engine with its states as the app hears them. */
function running(boot: () => Promise<BootedWallet>) {
  const engine = createEngine({ ...facts, boot })
  const states: EngineState[] = []
  const scope: { zkmEngine?: PageEntry } = {}
  const stop = serve(engine, scope, (state) => states.push(state))
  const settled = () => vi.waitFor(() => expect(states.at(-1)?.wallet).not.toBe("loading"))
  return { engine, states, scope, stop, settled }
}

let open: { engine: Engine; stop: () => void } | undefined
afterEach(() => {
  open?.stop()
  open?.engine.close()
  open = undefined
  vi.useRealTimers()
})

describe("engine state", () => {
  it("tells the app the wallet is loading, then where it runs", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    expect(page.states).toEqual([
      { ...facts, wallet: "loading" },
      { ...facts, wallet: "ready", store: "opfs", rollupAddress: ROLLUP },
    ])
  })

  it("reports a failed boot by its code and boots again after the backoff", async () => {
    vi.useFakeTimers()
    const boots = [
      () => Promise.reject(new WalletError("config.invalid")),
      () => Promise.resolve(booted()),
    ]
    const page = (open = running(() => boots.shift()!()))
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)).toEqual({
      ...facts,
      wallet: "failed",
      failure: { code: "config.invalid" },
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(page.states.at(-1)?.wallet).toBe("ready")
  })
})

describe("engine requests", () => {
  const ready = () => Promise.resolve(booted())
  const unknown = { ok: false, failure: { code: "invariant", detail: expect.any(String) } }

  it.each([
    { method: "blockNumber", params: "null", boot: ready, reply: { ok: true, value: BLOCK } },
    {
      method: "blockNumber",
      params: "null",
      boot: () => Promise.reject(new WalletError("wallet.notReady")),
      reply: { ok: false, failure: { code: "wallet.notReady" } },
    },
    { method: "constructor", params: "null", boot: ready, reply: unknown },
    { method: "blockNumber", params: "{", boot: ready, reply: unknown },
  ])("$method($params) replies $reply.ok over the page's entry", async (request) => {
    const page = (open = running(request.boot))
    await page.settled()
    const reply = await page.scope.zkmEngine!.request(request.method, request.params)
    expect(JSON.parse(reply)).toEqual(request.reply)
  })
})
