/** The contact pay screen's flow: who it pays, when it leaves unpaid, and how a submit ends. */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  memoryStore,
  TxInFlightError,
  WalletError,
  type Contact,
} from "@obsidion/front-core/headless"
import type { PayStage } from "../../../src/flows/contacts/contactPay"
import {
  openContactPayFlow,
  type ContactPayArgs,
  type ContactPayDeps,
  type ContactPayInputs,
} from "../../../src/flows/contacts/contactPayFlow"
import {
  contactPayBlocked,
  contactPayChecking,
  contactPayNotFound,
  contactPaySavesPayee,
  contactPayStart,
  contactPayUpgraded,
  type ContactPayRoute,
  type ContactPayState,
} from "../../../src/flows/contacts/contactPayTransition"

const ALICE: Contact = { name: "Alice", tag: "alice", address: "0x11", addressKind: "aztec-l2" }
const UNSAVED: Contact = { name: "alice", tag: "alice", address: "0x22", addressKind: "aztec-l2" }
const REQUEST = { id: "req-1", tag: "alice", amount: "5" }
const PASSKEY_CLOSED = new Error("prompt closed")

/** A send or request in flight, which the test moves through its stages and ends. */
interface Paying {
  args: ContactPayArgs
  stage(stage: PayStage): void
  resolve(result: { txHash?: string; contactUnsaved?: boolean }): void
  reject(error: unknown): void
}

function world(route: Partial<ContactPayRoute> = {}, over: Partial<ContactPayDeps> = {}) {
  const events: { name: string; props?: object }[] = []
  const reported: unknown[] = []
  const went: unknown[] = []
  const ended: string[] = []
  const paying: Paying[] = []
  let now = 10_000
  const seconds = memoryStore(now)
  /** Moves the page's clock on, ticking its seconds as the page does, and lets the beats it ends land. */
  const pass = async (ms: number) => {
    now += ms
    seconds.set(Math.floor(now / 1000) * 1000)
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const deps: ContactPayDeps = {
    route: { mode: "send", idOrTag: "alice", ...route },
    book: async () => [ALICE],
    lookUp: async () => UNSAVED,
    upgraded: async () => true,
    ready: async () => {},
    self: () => "me",
    pay: (args, onStage) =>
      new Promise((resolve, reject) => {
        const stage = (s: PayStage) => {
          try {
            onStage(s)
          } catch (e) {
            reject(e)
          }
        }
        paying.push({ args, stage, resolve, reject })
      }),
    walletAsset: { logo: "dai.svg", price: 1 },
    platform: {
      telemetry: {
        event: (name: string, props?: object) => void events.push({ name, props }),
        firstInPage: () => true,
      },
      errors: { report: (error: unknown) => void reported.push(error) },
      passkey: { isCancelled: (error: unknown) => error === PASSKEY_CLOSED },
    } as unknown as ContactPayDeps["platform"],
    clock: { now: () => now, seconds: seconds.readonly },
    ...over,
  }
  const inputs: ContactPayInputs = {
    amount: "5",
    parsed: 5,
    note: "  dinner ",
    outcome: {
      start: () => {},
      updateStage: () => {},
      finish: () => void ended.push("finished"),
      cancel: () => void ended.push("cancelled"),
    },
    navigate: ((to: string | number, options?: { replace?: boolean }) =>
      void went.push(options ? [to, options] : to)) as ContactPayInputs["navigate"],
  }
  const flow = openContactPayFlow(deps, () => inputs)
  const shown = new AbortController()
  return { flow, deps, inputs, shown, pass, events, reported, went, ended, paying }
}

/** Opens the screen and lets its reads land. */
async function opened(w: ReturnType<typeof world>) {
  w.flow.start(w.shown.signal)
  await vi.waitFor(() => {
    const s = w.flow.state.get()
    expect(s.entry).not.toBeUndefined()
    expect(contactPayUpgraded(s, w.flow.route)).toBeDefined()
  })
  return w
}

/** Submits, and waits for the flow to hand the pay its arguments. */
async function submitted(w: ReturnType<typeof world>) {
  const done = w.flow.submit()
  await vi.waitFor(() => expect(w.paying).toHaveLength(1))
  return { done, paying: w.paying[0]! }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("who the screen pays", () => {
  it.each([
    { name: "the person the page loaded", route: { contact: UNSAVED }, entry: UNSAVED },
    { name: "the book's entry for the route", route: {}, entry: ALICE },
    {
      name: "a registered tag the book lacks",
      route: {},
      over: { book: async () => [] },
      entry: UNSAVED,
    },
    {
      name: "nobody for a request whose payee the book lacks",
      route: { request: REQUEST },
      over: { book: async () => [] },
      entry: null,
    },
  ])("finds $name", async ({ route, over, entry }) => {
    const w = await opened(world(route, over))
    expect(w.flow.state.get().entry).toEqual(entry)
  })

  it("leaves the person unavailable, not unfound, when the book can't be read", async () => {
    const book = async (): Promise<readonly Contact[]> => {
      throw new Error("closed")
    }
    const w = world({}, { book })
    w.flow.start(w.shown.signal)
    await vi.waitFor(() => expect(w.flow.state.get().lookupFailure).toBe("contact.unavailable"))
    expect(w.flow.state.get().entry).toBeUndefined()
  })

  it("finds nobody for a request when the book can't be read, and logs the failure under its code", async () => {
    const closed = new Error("closed")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const book = async (): Promise<readonly Contact[]> => {
      throw closed
    }
    const w = await opened(world({ request: REQUEST }, { book }))
    expect(w.flow.state.get().entry).toBeNull()
    expect(w.flow.state.get().lookupFailure).toBeUndefined()
    expect(warn).toHaveBeenCalledWith("[contact.unavailable]", closed)
  })

  it.each([
    { from: undefined, went: [["/contacts/alice", { replace: true }]] },
    { from: "detail" as const, went: [-1] },
  ])("leaves once for a recipient on a retired rollup (from $from)", async ({ from, went }) => {
    const w = await opened(world({ from }, { upgraded: async () => false }))
    expect(contactPayUpgraded(w.flow.state.get(), w.flow.route)).toBe(false)
    expect(w.went).toEqual(went)
  })

  it("stays for an upgraded recipient", async () => {
    const w = await opened(world())
    expect(contactPayUpgraded(w.flow.state.get(), w.flow.route)).toBe(true)
    expect(w.went).toEqual([])
  })

  it("reports the funnel's top once across a replayed start", async () => {
    const w = world()
    w.flow.start(new AbortController().signal)
    await opened(w)
    expect(w.events.map((e) => e.name)).toEqual(["send_contact_selected"])
  })

  it.each([
    { route: { contact: ALICE, saved: true }, entry: ALICE, saves: false },
    { route: { contact: UNSAVED }, entry: UNSAVED, saves: true },
    { route: {}, entry: null, saves: true },
    { route: {}, entry: ALICE, saves: false },
    { route: {}, entry: { ...ALICE, autoAdded: true }, saves: true },
  ])("saves the payee: $saves", ({ route, entry, saves }) => {
    const full = { mode: "send" as const, idOrTag: "alice", ...route }
    expect(contactPaySavesPayee({ ...contactPayStart(full), entry }, full)).toBe(saves)
  })

  const UPGRADED = new Map([["alice", true]])
  it.each<{
    name: string
    route: Partial<ContactPayRoute>
    state: Partial<ContactPayState>
    notFound: boolean
    checking: boolean
    blocked: boolean
  }>([
    {
      name: "the book can't be read",
      route: {},
      state: { lookupFailure: "contact.unavailable" },
      notFound: false,
      checking: false,
      blocked: true,
    },
    {
      name: "a request's payee isn't in the book",
      route: { request: REQUEST },
      state: { entry: null, upgrades: UPGRADED },
      notFound: false,
      checking: false,
      blocked: false,
    },
    {
      name: "nobody has the tag",
      route: {},
      state: { entry: null },
      notFound: true,
      checking: false,
      blocked: true,
    },
    {
      name: "the upgrade is still read",
      route: {},
      state: { entry: ALICE },
      notFound: false,
      checking: true,
      blocked: true,
    },
    {
      name: "the send was refused",
      route: {},
      state: { entry: ALICE, upgrades: UPGRADED, refused: true },
      notFound: false,
      checking: false,
      blocked: true,
    },
    {
      name: "an upgraded person is found",
      route: {},
      state: { entry: ALICE, upgrades: UPGRADED },
      notFound: false,
      checking: false,
      blocked: false,
    },
  ])(
    "reads the form when $name: blocked $blocked",
    ({ route, state, notFound, checking, blocked }) => {
      const full = { mode: "send" as const, idOrTag: "alice", ...route }
      const s = { ...contactPayStart(full), ...state }
      expect({
        notFound: contactPayNotFound(s, full),
        checking: contactPayChecking(s, full),
        blocked: contactPayBlocked(s, full),
      }).toEqual({ notFound, checking, blocked })
    },
  )
})

describe("a submit", () => {
  it("waits for the services before it pays", async () => {
    let built!: () => void
    const ready = () => new Promise<void>((resolve) => (built = resolve))
    const w = await opened(world({}, { ready }))
    const done = w.flow.submit()
    await new Promise((resolve) => setImmediate(resolve))
    expect(w.flow.state.get().phase).toBe("working")
    expect(w.paying).toEqual([])
    built()
    await vi.waitFor(() => expect(w.paying).toHaveLength(1))
    w.paying[0]!.resolve({ txHash: "0x1" })
    await done
  })

  it("pays nothing and reports nothing when the screen goes while a service rebuilds", async () => {
    const ready = (signal?: AbortSignal) =>
      new Promise<void>((_, reject) =>
        signal?.addEventListener("abort", () => reject(new WalletError("aborted"))),
      )
    const w = await opened(world({}, { ready }))
    const done = w.flow.submit()
    w.shown.abort()
    await done
    expect(w.paying).toEqual([])
    expect(w.reported).toEqual([])
    expect(w.ended).toEqual(["cancelled"])
    expect(w.events.map((e) => e.name)).not.toContain("action_failed")
  })

  it("stops a request whose client still builds when the screen goes: nothing goes and nothing is reported", async () => {
    let asked: ContactPayArgs | undefined
    const pay: ContactPayDeps["pay"] = (args) =>
      new Promise((_, reject) => {
        asked = args
        if (args.mode === "request")
          args.signal.addEventListener("abort", () => reject(new WalletError("aborted")))
      })
    const w = await opened(world({ mode: "request" }, { pay }))
    void w.flow.submit()
    await vi.waitFor(() => expect(asked).toBeDefined())

    w.shown.abort()

    await vi.waitFor(() => expect(w.ended).toEqual(["cancelled"]))
    expect(w.reported).toEqual([])
    expect(w.events.map((e) => e.name)).not.toContain("request_created")
  })

  it("sends a request, holds its success beat, then finishes", async () => {
    const w = await opened(world({ mode: "request" }))
    const { done, paying } = await submitted(w)
    expect(paying.args).toMatchObject({ mode: "request", tag: "alice", note: "dinner" })
    paying.resolve({})
    await done
    expect(w.flow.state.get().phase).toBe("sent")
    await w.pass(1000)
    expect(w.went).toEqual([])
    await w.pass(1000)
    expect(w.went).toEqual([["/contacts/alice", { replace: true }]])
    await w.pass(1000)
    expect(w.went).toHaveLength(1)
  })

  it.each(["before", "after"])(
    "drops the success beat when the screen goes %s the request lands",
    async (when) => {
      const w = await opened(world({ mode: "request" }))
      const { done, paying } = await submitted(w)
      if (when === "before") w.shown.abort()
      paying.resolve({})
      await done
      w.shown.abort()
      await w.pass(2000)
      expect(w.went).toEqual([])
    },
  )

  it.each([
    {
      name: "a cancel before proving",
      end: (p: Paying, w: ReturnType<typeof world>) => {
        w.flow.cancel()
        p.stage("proving")
      },
    },
    { name: "a closed passkey prompt", end: (p: Paying) => p.reject(PASSKEY_CLOSED) },
  ])("returns to confirm after $name, reporting nothing", async ({ end }) => {
    const w = await opened(world({ request: REQUEST }))
    const { done, paying } = await submitted(w)
    end(paying, w)
    await done
    expect(w.flow.state.get().phase).toBe("confirm")
    expect(w.ended).toEqual(["cancelled"])
    expect(w.reported).toEqual([])
  })

  it("leaves an in-flight send to the chain: it stays on the hand-off and reports nothing", async () => {
    const w = await opened(world())
    const { done, paying } = await submitted(w)
    paying.reject(new TxInFlightError("0xabc", new Error("timeout")))
    await done
    expect(w.flow.state.get().phase).toBe("working")
    expect(w.reported).toEqual([])
    expect(w.events.at(-1)).toMatchObject({ name: "send_submitted", props: { in_flight: true } })
  })

  it("shows the send-time refusal without reporting it", async () => {
    const w = await opened(world())
    w.flow.toConfirm()
    const { done, paying } = await submitted(w)
    paying.reject(new WalletError("contact.notUpgraded", undefined, { data: { tag: "alice" } }))
    await done
    expect(w.flow.state.get()).toMatchObject({ phase: "confirm", refused: true, failedOnce: false })
    expect(w.reported).toEqual([])
  })

  it("reports a failure, and counts the next submit as a retry", async () => {
    const w = await opened(world())
    w.flow.toConfirm()
    const failure = new Error("node down")
    const first = await submitted(w)
    first.paying.reject(failure)
    await first.done
    expect(w.flow.state.get()).toMatchObject({ phase: "confirm", failedOnce: true })
    expect(w.reported).toEqual([failure])
    void w.flow.submit()
    expect(w.events.map((e) => e.name)).toContain("retry_clicked")
  })

  it("sends straight from the amount, and returns there when nothing was sent", async () => {
    const w = await opened(world())
    const done = w.flow.sendNow()
    await vi.waitFor(() => expect(w.paying).toHaveLength(1))
    expect(w.flow.state.get().phase).toBe("working")
    expect(w.events.map((e) => e.name)).toContain("send_amount_confirmed")
    w.paying[0]!.reject(PASSKEY_CLOSED)
    await done
    expect(w.flow.state.get().phase).toBe("amount")
  })

  it("reports contact.unsaved over a send that landed without saving its contact", async () => {
    const w = await opened(world())
    const { done, paying } = await submitted(w)
    paying.resolve({ txHash: "0x1", contactUnsaved: true })
    await done
    expect(w.ended).toEqual(["finished"])
    expect(w.reported).toEqual([expect.objectContaining({ code: "contact.unsaved" })])
  })

  it("reports nothing for a send that saved its contact", async () => {
    const w = await opened(world())
    const { done, paying } = await submitted(w)
    paying.resolve({ txHash: "0x1" })
    await done
    expect(w.reported).toEqual([])
  })

  it("keeps a failure off the screen once the user has left it", async () => {
    const w = await opened(world())
    const { done, paying } = await submitted(w)
    w.flow.leave()
    paying.reject(new Error("node down"))
    await done
    expect(w.went).toEqual([["/contacts/alice", { replace: true }]])
    expect(w.reported).toEqual([])
  })
})
