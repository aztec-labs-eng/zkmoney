// @vitest-environment node
/**
 * The verify sheet's flow, over a page's real Operations and prover. zkPassport's bridge and the
 * user's phone are fakes, and so is the sdk's `issue`, which leaves its transaction to the chain.
 */
import { describe, expect, it, vi } from "vitest"
import { TxInFlightError, WalletError, type ErrorCode } from "@obsidion/core/errors"
import {
  createOperations,
  createProver,
  memoryBackend,
  memoryStore,
  openDatabase,
  type PhoneStage,
  type TabStash,
  type VerifyRequest,
} from "@obsidion/front-core/headless"
import { runOperation } from "../../../src/operations/operations"
import { CREDENTIAL_FLOW, openVerifyFlow } from "../../../src/flows/verified/verifyFlow"

type Proof = { capsules: string }

const NOW = 1_800_000_000_000
const HASH = `0x${"0a".repeat(32)}`
const PROOF: Proof = { capsules: "outer_count_7" }

/** What the phone did on a request's topic; the bridge replays it to every page that listens. */
interface Topic {
  stage?: PhoneStage
  answer?: { proof: Proof } | { refused: ErrorCode }
  pages: Set<() => void>
}

/** zkPassport's bridge: a request's topic outlives the page that opened it. */
function bridge() {
  const topics = new Map<string, Topic>()
  const topic = (key: string) => {
    if (!topics.has(key)) topics.set(key, { pages: new Set() })
    return topics.get(key)!
  }
  let opened = 0
  let asked = 0
  let connected = Promise.resolve()
  const open = async (resume: string | undefined, signal: AbortSignal) => {
    asked++
    await connected
    const key = resume ?? `topic-${++opened}`
    const on = topic(key)
    const phone = memoryStore<PhoneStage | undefined>(undefined)
    const proof = new Promise<Proof>((resolve, reject) => {
      const hear = () => {
        phone.set(on.stage)
        if (on.answer && "proof" in on.answer) resolve(on.answer.proof)
        else if (on.answer) reject(new WalletError(on.answer.refused))
      }
      on.pages.add(hear)
      // As the browser's: the sheet going ends the request, and its proof rejects.
      const stop = () => {
        on.pages.delete(hear)
        reject(signal.reason)
      }
      if (signal.aborted) stop()
      else signal.addEventListener("abort", stop, { once: true })
      hear()
    })
    const request: VerifyRequest<Proof> = {
      url: `https://zkpassport.id/r?topic=${key}`,
      resume: key,
      phone: phone.readonly,
      proof,
    }
    return request
  }
  /** The user's phone on the request at `url`. */
  const phoneAt = (url: string) => {
    const on = topic(new URL(url).searchParams.get("topic")!)
    const tell = (change: Partial<Topic>) => {
      Object.assign(on, change)
      for (const hear of on.pages) hear()
    }
    return {
      scan: () => tell({ stage: "received" }),
      prove: () => tell({ stage: "proved", answer: { proof: PROOF } }),
      refuse: (code: ErrorCode) => tell({ answer: { refused: code } }),
    }
  }
  /** Holds each request after this until the returned call, as a bridge still connecting. */
  const stall = () => {
    let connect!: () => void
    connected = new Promise<void>((resolve) => {
      connect = resolve
    })
    return connect
  }
  return { open, phoneAt, stall, asked: () => asked }
}

/** A browser tab: its database, its session storage and zkPassport's bridge outlive a reload. */
function tab() {
  const saved = new Map<string, string>()
  const stash: TabStash = {
    get: (key) => saved.get(key) ?? null,
    set: (key, value) => void saved.set(key, value),
    remove: (key) => void saved.delete(key),
  }
  return { backend: memoryBackend(), stash, bridge: bridge() }
}

/** A page of `tab` with its verify sheet open. */
async function page({ backend, stash, bridge }: ReturnType<typeof tab>) {
  const now = () => NOW
  const operations = createOperations({ db: openDatabase(backend), now })
  await operations.ready
  const session = { operations, page: { prover: createProver({ now }), now } }
  const flow = openVerifyFlow<Proof>({
    open: bridge.open,
    issue: (_proof, operationId) =>
      runOperation(
        session,
        () => false,
        { operationId, flow: CREDENTIAL_FLOW, summary: "Verify your ID" },
        async (op) => {
          await op.sent(HASH)
          throw new TxInFlightError(HASH, new Error("not included yet"))
        },
      ),
    operations,
    stash,
  })
  const shown = new AbortController()
  flow.start(shown.signal)
  const step = () => flow.state.get()
  /** The url the phone scans, once the request is open. */
  const url = async () => {
    await vi.waitFor(() => expect(step().kind).toBe("scan"))
    return (step() as { url: string }).url
  }
  return { flow, shown, operations, step, url }
}

/** A node whose receipt shows the transaction included. */
const included = {
  getTxReceipt: async () =>
    ({ status: "proposed", executionResult: "success", blockNumber: 7 } as never),
}

describe("the verify flow", () => {
  it("resumes a request after a reload before the proof, and issues the phone's proof", async () => {
    const browser = tab()
    const first = await page(browser)
    const phone = browser.bridge.phoneAt(await first.url())
    phone.scan()
    await vi.waitFor(() => expect(first.step()).toEqual({ kind: "phone", stage: "received" }))

    first.shown.abort()
    const reloaded = await page(browser)
    await vi.waitFor(() => expect(reloaded.step()).toEqual({ kind: "phone", stage: "received" }))
    phone.prove()

    await vi.waitFor(() => expect(reloaded.step().kind).toBe("issuing"))
    const { operationId } = reloaded.step() as { operationId: string }
    await vi.waitFor(() =>
      expect(reloaded.operations.view.get().records).toContainEqual(
        expect.objectContaining({ operationId, flow: CREDENTIAL_FLOW, state: "sent" }),
      ),
    )
  })

  it("follows a sent issue after a reload until the chain settles it", async () => {
    const browser = tab()
    const first = await page(browser)
    browser.bridge.phoneAt(await first.url()).prove()
    await vi.waitFor(() =>
      expect(first.operations.view.get().records).toContainEqual(
        expect.objectContaining({ state: "sent" }),
      ),
    )
    const sent = first.step()

    first.shown.abort()
    const reloaded = await page(browser)
    await vi.waitFor(() => expect(reloaded.step()).toEqual(sent))
    await reloaded.operations.resolveSent(included)

    await vi.waitFor(() => expect(reloaded.step()).toEqual({ kind: "done" }))
  })

  it.each<ErrorCode>(["verified.scanDeclined", "verified.scanFailed"])(
    "ends a scan refused with %s in failed, and a retry opens a new request",
    async (code) => {
      const browser = tab()
      const sheet = await page(browser)
      const refused = await sheet.url()
      browser.bridge.phoneAt(refused).refuse(code)
      await vi.waitFor(() => expect(sheet.step()).toEqual({ kind: "failed", code }))

      sheet.flow.retry()

      expect(await sheet.url()).not.toBe(refused)
    },
  )

  it("leaves no rejection unhandled when the sheet goes while the request opens", async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => void unhandled.push(reason)
    process.on("unhandledRejection", onUnhandled)
    try {
      const browser = tab()
      const connect = browser.bridge.stall()
      const sheet = await page(browser)
      await vi.waitFor(() => expect(browser.bridge.asked()).toBe(1))

      sheet.shown.abort()
      connect()
      await new Promise((resolve) => setTimeout(resolve, 10))

      expect(unhandled).toEqual([])
      expect(sheet.step()).toEqual({ kind: "requesting" })
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })
})
