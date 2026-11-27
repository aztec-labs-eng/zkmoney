/** The connect landing: the stash it takes once, the preview it shows, and the add it confirms. */
import { describe, expect, it } from "vitest"
import { toFailure, type ErrorCode } from "@obsidion/core/errors"
import type { Contact } from "@obsidion/front-core/headless"
import type { ConnectStash } from "../../../src/connectStash"
import copy from "../../../src/contacts/ConnectReceiveScreen/ConnectReceiveScreen.copy"
import type {
  ConnectConfirmResult,
  ConnectPreview,
  ConnectPreviewResult,
} from "../../../src/flows/contacts/connectReceive"
import {
  openConnectReceiveFlow,
  type ConnectReceiveDeps,
} from "../../../src/flows/contacts/connectReceiveFlow"

const STASH: ConnectStash = { hash: "#packet" }
const ALICE: Contact = { name: "alice", tag: "alice", address: "0x22", addressKind: "aztec-l2" }
const PREVIEW = { contact: ALICE } as ConnectPreview

/** The fake platform's words for a code. */
const wordsFor = (code: ErrorCode) => `words for ${code}`

/** A promise the test settles. */
function later<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function world(stash: ConnectStash | null = STASH) {
  const previewing = later<ConnectPreviewResult>()
  const confirming = later<ConnectConfirmResult>()
  const reported: { error: unknown; context: string; message?: string }[] = []
  const went: unknown[] = []
  let stashed = stash
  const deps: ConnectReceiveDeps = {
    takeStash: () => {
      const taken = stashed
      stashed = null
      return taken
    },
    preview: () => previewing.promise,
    confirm: () => confirming.promise,
    platform: {
      errors: {
        report: (error: unknown, context: string, options?: { message?: string }) =>
          void reported.push({ error, context, message: options?.message }),
        message: (error: unknown) => wordsFor(toFailure(error).code),
      },
    } as unknown as ConnectReceiveDeps["platform"],
  }
  const flow = openConnectReceiveFlow(deps, () => ({
    navigate: (to, options) => void went.push([to, options]),
  }))
  return { flow, previewing, confirming, reported, went }
}

/** Settles `promise`'s handlers. */
const settled = async (promise: Promise<unknown>) => {
  await Promise.allSettled([promise])
  await new Promise((resolve) => setImmediate(resolve))
}

describe("the connect landing", () => {
  it("leaves for the contacts when the tab holds no stash", () => {
    const w = world(null)
    w.flow.start(new AbortController().signal)
    expect(w.went).toEqual([["/contacts", { replace: true }]])
  })

  it("takes the stash once across a replayed start, and shows the first start's preview", async () => {
    const w = world()
    const first = new AbortController()
    w.flow.start(first.signal)
    first.abort()
    w.flow.start(new AbortController().signal)
    expect(w.went).toEqual([])
    w.previewing.resolve({ kind: "confirm", preview: PREVIEW })
    await settled(w.previewing.promise)
    expect(w.flow.state.get().sheet).toEqual({ kind: "confirm", preview: PREVIEW })
  })

  it.each([
    {
      name: "resolves",
      end: (w: ReturnType<typeof world>) => w.previewing.resolve({ kind: "self-scan" }),
    },
    { name: "fails", end: (w: ReturnType<typeof world>) => w.previewing.reject(new Error("down")) },
  ])("ignores a preview that $name after the screen went", async ({ end }) => {
    const w = world()
    const shown = new AbortController()
    w.flow.start(shown.signal)
    shown.abort()
    end(w)
    await settled(w.previewing.promise)
    expect(w.flow.state.get().sheet).toEqual({ kind: "loading" })
    expect(w.reported).toEqual([])
  })

  it.each([
    {
      name: "a refused packet",
      end: (w: ReturnType<typeof world>) =>
        w.previewing.resolve({ kind: "error", code: "connect.tagMismatch" }),
      sheet: { kind: "error", code: "connect.tagMismatch" },
      report: { context: "contacts:connect-preview", message: wordsFor("connect.tagMismatch") },
    },
    {
      name: "a failed read",
      end: (w: ReturnType<typeof world>) => w.previewing.reject(new Error("down")),
      sheet: { kind: "error", code: "unknown" },
      report: { context: "contacts:connect-preview", message: copy.unreadable },
    },
  ])("reports $name and leaves through the error sheet", async ({ end, sheet, report }) => {
    const w = world()
    w.flow.start(new AbortController().signal)
    end(w)
    await settled(w.previewing.promise)
    expect(w.flow.state.get().sheet).toEqual(sheet)
    expect(w.reported).toMatchObject([report])
  })
})

describe("adding the contact", () => {
  async function previewed() {
    const w = world()
    w.flow.start(new AbortController().signal)
    w.previewing.resolve({ kind: "confirm", preview: PREVIEW })
    await settled(w.previewing.promise)
    return w
  }

  it("opens the added contact's chat", async () => {
    const w = await previewed()
    const adding = w.flow.add()
    expect(w.flow.state.get().adding).toBe(true)
    w.confirming.resolve({ kind: "added", contact: ALICE, navigateId: "@alice", pending: false })
    await adding
    expect(w.flow.state.get().adding).toBe(false)
    expect(w.went).toEqual([["/contacts/%40alice", { replace: true }]])
  })

  it("says which saved contact blocked the add", async () => {
    const w = await previewed()
    const existing: Contact = { ...ALICE, name: "Alice", tag: "ally" }
    const adding = w.flow.add()
    w.confirming.resolve({ kind: "conflict", contact: existing })
    await adding
    expect(w.flow.state.get()).toEqual({
      adding: false,
      sheet: { kind: "conflict", scanned: ALICE, existing },
    })
    expect(w.went).toEqual([])
  })

  it("reports a failed add and leaves through the error sheet", async () => {
    const w = await previewed()
    const adding = w.flow.add()
    const failed = { kind: "error", code: "connect.invalid" } as const
    w.confirming.resolve(failed)
    await adding
    expect(w.flow.state.get().sheet).toEqual(failed)
    expect(w.reported).toMatchObject([
      { context: "contacts:connect-confirm", message: wordsFor("connect.invalid") },
    ])
  })
})
