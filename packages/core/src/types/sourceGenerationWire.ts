// A source generation in a worker: `SourceGenerationModule` over postMessage. The worker serves
// the module, and the page gets a proxy of it. Only plain data, byte arrays and two kinds of
// reference cross: a function the receiver calls back (the passkey, the deposit descriptors), and
// a handle to an object that stays in the worker (a session, a refund runtime). The generation's
// build compiles this file beside `sourceGeneration.ts`, so it imports nothing else.
import { SOURCE_GENERATION_PROTOCOL, type SourceGenerationModule } from "./sourceGeneration.js"

/** For each object kind, the methods it answers, and the kind a method returns or `data`. */
const METHODS = {
  module: { accountAddress: "data", open: "session" },
  session: {
    balance: "data",
    sipaEvents: "data",
    frozenSummary: "data",
    refundRuntime: "runtime",
  },
  runtime: { validate: "data", candidates: "data", build: "data", refunded: "data" },
} as const

/** The plain fields that cross with each object kind's handle. */
const FIELDS = {
  module: ["protocol", "aztecVersion"],
  session: ["address"],
  runtime: ["identity"],
} as const

type Kind = keyof typeof METHODS

export type SourceGenerationMessage =
  | { v: number; type: "call"; id: number; handle: number; method: string; args: unknown[] }
  | { v: number; type: "callback"; id: number; fn: number; args: unknown[] }
  | { v: number; type: "result"; id: number; ok: true; value: unknown }
  | { v: number; type: "result"; id: number; ok: false; error: string }

/** The side of a `MessagePort` or a `Worker` this boundary uses. */
export interface SourceGenerationPort {
  postMessage(message: unknown): void
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const isId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0

/** Whether `m` is a well-formed message of this protocol. */
export function isSourceGenerationMessage(m: unknown): m is SourceGenerationMessage {
  if (!isRecord(m) || m.v !== SOURCE_GENERATION_PROTOCOL || !isId(m.id)) return false
  switch (m.type) {
    case "call":
      return isId(m.handle) && typeof m.method === "string" && Array.isArray(m.args)
    case "callback":
      return isId(m.fn) && Array.isArray(m.args)
    case "result":
      return m.ok === true ? "value" in m : m.ok === false && typeof m.error === "string"
    default:
      return false
  }
}

type Fn = (...args: unknown[]) => Promise<unknown>

/** One side of the boundary: the objects and functions it lends, and its calls in flight. */
class Endpoint {
  private next = 0
  private readonly objects = new Map<number, { kind: Kind; target: Record<string, unknown> }>()
  private readonly fns = new Map<number, Fn>()
  private readonly pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >()

  constructor(private readonly port: SourceGenerationPort) {
    port.addEventListener("message", ({ data }) => void this.receive(data))
  }

  lend(kind: Kind, target: object) {
    const handle = this.next++
    this.objects.set(handle, { kind, target: target as Record<string, unknown> })
    const fields = Object.fromEntries(
      FIELDS[kind].map((field) => [field, (target as Record<string, unknown>)[field]]),
    )
    return { $handle: handle, kind, fields }
  }

  /** A proxy of the object the other side lent as `ref`. */
  proxy(ref: { $handle: number; kind: Kind; fields: Record<string, unknown> }) {
    const methods = Object.keys(METHODS[ref.kind]).map((method) => [
      method,
      (...args: unknown[]) => this.request({ type: "call", handle: ref.$handle, method, args }),
    ])
    return { ...ref.fields, ...Object.fromEntries(methods) }
  }

  private request(
    m:
      | { type: "call"; handle: number; method: string; args: unknown[] }
      | { type: "callback"; fn: number; args: unknown[] },
  ): Promise<unknown> {
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.port.postMessage({
        ...m,
        v: SOURCE_GENERATION_PROTOCOL,
        id,
        args: this.encode(m.args),
      })
    })
  }

  private encode(value: unknown): unknown {
    if (typeof value === "function") {
      const fn = this.next++
      this.fns.set(fn, value as Fn)
      return { $fn: fn }
    }
    if (value instanceof Uint8Array || !isRecord(value)) return value
    if (Array.isArray(value)) return value.map((item) => this.encode(item))
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.encode(v)]))
  }

  private decode(value: unknown): unknown {
    if (value instanceof Uint8Array || !isRecord(value)) return value
    if (Array.isArray(value)) return value.map((item) => this.decode(item))
    if (isId(value.$fn)) {
      const fn = value.$fn
      return (...args: unknown[]) => this.request({ type: "callback", fn, args })
    }
    if (isId(value.$handle) && typeof value.kind === "string" && Object.hasOwn(METHODS, value.kind))
      return this.proxy(value as never)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.decode(v)]))
  }

  private async receive(data: unknown) {
    if (isRecord(data) && data.type === "ready") return
    if (!isSourceGenerationMessage(data)) {
      console.warn("[source-generation] dropped a malformed or other-protocol message")
      return
    }
    if (data.type === "result") {
      const waiting = this.pending.get(data.id)
      this.pending.delete(data.id)
      if (!waiting) return
      if (data.ok) waiting.resolve(this.decode(data.value))
      else waiting.reject(new Error(data.error))
      return
    }
    const reply = (result: { ok: true; value: unknown } | { ok: false; error: string }) =>
      this.port.postMessage({
        v: SOURCE_GENERATION_PROTOCOL,
        type: "result",
        id: data.id,
        ...result,
      })
    try {
      const args = data.args.map((arg) => this.decode(arg))
      if (data.type === "callback") {
        const fn = this.fns.get(data.fn)
        if (!fn) throw new Error(`No function ${data.fn} on this side`)
        reply({ ok: true, value: this.encode(await fn(...args)) })
        return
      }
      const object = this.objects.get(data.handle)
      const methods: Record<string, string> = object ? METHODS[object.kind] : {}
      const returns = Object.hasOwn(methods, data.method) ? methods[data.method] : undefined
      if (!object || !returns) throw new Error(`No method ${data.method} on handle ${data.handle}`)
      const value = await (object.target[data.method] as Fn)(...args)
      reply({
        ok: true,
        value: returns === "data" ? value : this.lend(returns as Kind, value as object),
      })
    } catch (error) {
      reply({ ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
}

/** The first message a worker sends: the module's fields, in the worker's protocol. */
interface Ready {
  v: number
  type: "ready"
  fields: { protocol: number; aztecVersion: string }
}

/** Serve `module` on `port`, as handle 0, and announce it. */
export function serveSourceGeneration(port: SourceGenerationPort, module: SourceGenerationModule) {
  const { fields } = new Endpoint(port).lend("module", module)
  port.postMessage({ v: SOURCE_GENERATION_PROTOCOL, type: "ready", fields } as Ready)
}

/** The module served on `port`, once it announces itself. Refuses another protocol. */
export function connectSourceGeneration(
  port: SourceGenerationPort,
  timeoutMs = 60_000,
): Promise<SourceGenerationModule> {
  return new Promise((resolve, reject) => {
    // The endpoint exists before the announcement, so no later message can arrive unheard.
    const endpoint = new Endpoint(port)
    let settled = false
    const timer = setTimeout(() => {
      settled = true
      reject(new Error("The source generation worker did not start"))
    }, timeoutMs)
    port.addEventListener("message", ({ data }) => {
      if (settled || !isRecord(data) || data.type !== "ready") return
      settled = true
      clearTimeout(timer)
      const ready = data as unknown as Ready
      if (ready.v !== SOURCE_GENERATION_PROTOCOL)
        return reject(
          new Error(
            `The source generation speaks protocol ${ready.v}, not ${SOURCE_GENERATION_PROTOCOL}`,
          ),
        )
      resolve(endpoint.proxy({ $handle: 0, kind: "module", fields: ready.fields }) as never)
    })
  })
}
