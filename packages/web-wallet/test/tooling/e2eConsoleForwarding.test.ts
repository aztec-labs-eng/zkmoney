/** What the e2e specs copy from a page's console into the run log. */
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest"
import type { Page } from "@playwright/test"
import { forwardBrowserProblems } from "../../e2e/support/console"

type Handler = (arg: unknown) => void

/** A page whose console and uncaught errors the test drives. */
function fakePage() {
  const handlers: Record<string, Handler[]> = {}
  const page = {
    on: (event: string, handler: Handler) => (handlers[event] ??= []).push(handler),
  } as unknown as Page
  const emit = (event: string, arg: unknown) => handlers[event]?.forEach((h) => h(arg))
  const log = (type: string, text: string) =>
    emit("console", { type: () => type, text: () => text })
  return { page, log, throwError: (err: Error) => emit("pageerror", err) }
}

let printed: MockInstance<typeof console.log>
beforeEach(() => {
  printed = vi.spyOn(console, "log").mockImplementation(() => {})
})
afterEach(() => printed.mockRestore())

const lines = () => printed.mock.calls.map(([line]) => line)

describe("forwardBrowserProblems", () => {
  it("forwards the ticket prover's laps and the per-transaction proving line", () => {
    const { page, log } = fakePage()
    forwardBrowserProblems(page, "visitor")
    log("log", "[golden-ticket] wasm ready +210ms")
    log("log", "[golden-ticket] proof in 9120ms")
    log("info", "wallet [Perf][ProveTx] pre_prove=12ms sim=300ms proving=4200ms total=5840ms")
    expect(lines()).toEqual([
      "[visitor:log] [golden-ticket] wasm ready +210ms",
      "[visitor:log] [golden-ticket] proof in 9120ms",
      "[visitor:info] wallet [Perf][ProveTx] pre_prove=12ms sim=300ms proving=4200ms total=5840ms",
    ])
  })

  it("forwards warnings, errors and uncaught exceptions, and drops other chatter", () => {
    const { page, log, throwError } = fakePage()
    forwardBrowserProblems(page)
    log("log", "[past-user] loaded circuit")
    log("info", "Sent transaction 0x01")
    log("debug", "[Perf] unrelated")
    log("error", "Failed to load resource: the server responded with a status of 404")
    log("warning", "TEE connect failed")
    log("error", "paylink claim failed")
    throwError(new Error("boom"))
    expect(lines()).toEqual([
      "[browser:warning] TEE connect failed",
      "[browser:error] paylink claim failed",
      "[browser:pageerror] Error: boom",
    ])
  })
})
