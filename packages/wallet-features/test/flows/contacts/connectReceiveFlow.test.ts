/** The connect landing: the stash it takes once, the preview it shows, and the add it confirms. */
import { describe, expect, it, vi } from "vitest"
import { toFailure, type ErrorCode } from "@obsidion/core/errors"
import {
  createContacts,
  decodeInline,
  encodeInline,
  fixed,
  memoryBackend,
  openDatabase,
  type Contact,
} from "@obsidion/front-core/headless"
import type { ConnectStash } from "../../../src/connectStash"
import {
  previewConnect,
  stashToPayload,
  type ConnectConfirmResult,
  type ConnectPreview,
  type ConnectPreviewResult,
} from "../../../src/flows/contacts/connectReceive"
import {
  connectReceiveFlowDeps,
  openConnectReceiveFlow,
  type ConnectReceiveDeps,
} from "../../../src/flows/contacts/connectReceiveFlow"

const STASH: ConnectStash = { hash: "#packet" }
const ALICE: Contact = { name: "alice", tag: "alice", address: "0x22", addressKind: "aztec-l2" }
const PREVIEW = { contact: ALICE } as ConnectPreview
const DOWN = new Error("down")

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
      end: (w: ReturnType<typeof world>) => w.previewing.reject(DOWN),
      sheet: { kind: "error", code: "unknown" },
      report: {
        context: "contacts:connect-preview",
        error: { code: "connect.unreadable", cause: DOWN },
      },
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

describe("a failed Registry read", () => {
  /** A landing whose previews answer `results` in turn. */
  function retrying(results: ConnectPreviewResult[]) {
    const previewed: ConnectStash[] = []
    const reported: { code: unknown; detail?: string; retry?: { run: () => void } }[] = []
    const went: unknown[] = []
    const deps: ConnectReceiveDeps = {
      takeStash: () => STASH,
      preview: async (stash) => {
        previewed.push(stash)
        return results.shift()!
      },
      confirm: async () => ({ kind: "error", code: "unknown" }),
      platform: {
        errors: {
          report: (error: unknown, _: string, options?: { retry?: { run: () => void } }) =>
            void reported.push({
              code: toFailure(error).code,
              detail: toFailure(error).detail,
              retry: options?.retry,
            }),
          message: (error: unknown) => wordsFor(toFailure(error).code),
        },
      } as unknown as ConnectReceiveDeps["platform"],
    }
    const flow = openConnectReceiveFlow(deps, () => ({
      navigate: (to, options) => void went.push([to, options]),
    }))
    return { flow, previewed, reported, went }
  }
  const tick = () => new Promise((resolve) => setImmediate(resolve))
  const why = "L1 RPC failed (503)"

  it("keeps the landing and previews the same code again on Try again", async () => {
    const w = retrying([
      { kind: "error", code: "connect.unchecked", detail: why },
      { kind: "confirm", preview: PREVIEW },
    ])
    w.flow.start(new AbortController().signal)
    await tick()
    expect(w.flow.state.get().sheet).toEqual({ kind: "unchecked" })
    expect(w.reported).toMatchObject([{ code: "connect.unchecked", detail: why }])
    w.reported[0].retry!.run()
    expect(w.flow.state.get().sheet).toEqual({ kind: "loading" })
    await tick()
    expect(w.flow.state.get().sheet).toEqual({ kind: "confirm", preview: PREVIEW })
    expect(w.previewed).toEqual([STASH, STASH])
    expect(w.went).toEqual([])
  })

  it("offers no second try for a refused packet", async () => {
    const w = retrying([{ kind: "error", code: "connect.tagMismatch" }])
    w.flow.start(new AbortController().signal)
    await tick()
    expect(w.flow.state.get().sheet).toEqual({ kind: "error", code: "connect.tagMismatch" })
    expect(w.reported).toMatchObject([{ code: "connect.tagMismatch", retry: undefined }])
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

describe("the connect landing's deps", () => {
  const PEER_XMTP = `0x${"ab".repeat(20)}`
  const PEER_L2 = `0x${"2".repeat(64)}`
  const OWN_L2 = `0x${"3".repeat(64)}`

  it("send the connect-back on the session's messaging client once the contact is added", async () => {
    const sent: string[] = []
    const client = {
      sendConnectBack: async (peer: string) => {
        sent.push(peer.toLowerCase())
        return { ok: true }
      },
    }
    const session = {
      contacts: createContacts({ db: openDatabase(memoryBackend()), now: () => 0 }),
      identity: { get: () => ({ value: { handle: "bob", address: OWN_L2 } }) },
      xmtpClient: fixed("xmtpClient", client),
      page: {},
    } as unknown as Parameters<typeof connectReceiveFlowDeps>[0]
    const deps = connectReceiveFlowDeps(session, { takeStash: () => null })
    const packet = encodeInline({
      version: "1.0:testnet",
      kind: "handshake",
      xmtpHandle: PEER_XMTP,
      uuid: "a1b2c3d4-e5f6-4a7b-89ab-cdef01234567",
      l2Address: PEER_L2,
      tag: "alice",
    })
    const previewed = await previewConnect(stashToPayload({ hash: `#${packet}` }), {
      decodeInline,
      verifyTag: async () => ({ status: "resolved", l2Address: PEER_L2, xmtpAddress: PEER_XMTP }),
      ownTag: "bob",
      ownL2Address: OWN_L2,
    })
    if (previewed.kind !== "confirm") throw new Error(`expected confirm, got ${previewed.kind}`)

    expect(await deps.confirm(previewed.preview)).toMatchObject({ kind: "added" })
    await vi.waitFor(() => expect(sent).toEqual([PEER_XMTP]))
  })
})
