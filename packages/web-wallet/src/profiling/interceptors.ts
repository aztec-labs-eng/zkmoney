import { bestEffort, bestEffortSync } from "@obsidion/core/errors"
import type { ServiceBase } from "@obsidion/sdk"
import type { Profiler } from "./index"
import { findAncestorSpan } from "./context"
import type { Profiled } from "./types"

const SKIP_FOR_BATCH_PARENT: ReadonlySet<"node" | "rpc"> = new Set(["node", "rpc"])

const SERVICE_PATH_PREFIX = "/svc/"

function requestUrl(input: RequestInfo | URL): URL | null {
  try {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    return new URL(raw, window.location.origin)
  } catch {
    return null
  }
}

function describeRequest(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): { label: string; batched: boolean } | null {
  const url = requestUrl(input)
  const method = (
    init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")
  ).toUpperCase()
  const body = init?.body

  if (typeof body === "string" && (body.startsWith("{") || body.startsWith("["))) {
    const parsed = bestEffortSync("unknown", () => JSON.parse(body), undefined)
    if (Array.isArray(parsed)) {
      return {
        label: `[batch] ${parsed
          .map((r: { method?: unknown } | null) => r?.method ?? "?")
          .join(", ")}`,
        batched: true,
      }
    }
    if (parsed?.method) return { label: String(parsed.method), batched: false }
  }
  if (body != null) return { label: `${method} ${url?.pathname ?? "?"}`, batched: false }
  if (url?.pathname.startsWith(SERVICE_PATH_PREFIX)) {
    return { label: `${method} ${url.pathname}`, batched: false }
  }
  return null
}

export function installFetchInterceptor(profiler: Profiler): () => void {
  const original = window.fetch.bind(window)

  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (!profiler.isRecording) return original(input, init)

    const described = describeRequest(input, init)
    if (!described) return original(input, init)

    const parentOverride = described.batched
      ? findAncestorSpan(SKIP_FOR_BATCH_PARENT) ?? null
      : undefined

    return profiler.runSpan(
      described.label,
      "rpc",
      async () => await original(input, init),
      undefined,
      parentOverride,
    ) as Promise<Response>
  }

  return () => {
    window.fetch = original
  }
}

function decodeMsgpackOpName(buf: Uint8Array): string | null {
  try {
    let pos = 0
    const u8 = (o: number) => buf[o]

    const outer = u8(pos++)
    if ((outer & 0xf0) !== 0x90) return null
    const inner = u8(pos++)
    if ((inner & 0xf0) !== 0x90) return null
    const strHdr = u8(pos++)
    let strLen: number
    if ((strHdr & 0xe0) === 0xa0) {
      strLen = strHdr & 0x1f
    } else if (strHdr === 0xd9) {
      strLen = u8(pos++)
    } else {
      return null
    }
    let name = ""
    for (let i = 0; i < strLen && pos < buf.length; i++) {
      name += String.fromCharCode(u8(pos++))
    }
    return name || null
  } catch {
    return null
  }
}

interface Backend {
  call: Profiled<(input: Uint8Array) => unknown>
}

type Instance = { backend?: Backend } | undefined

interface Singleton {
  getSingleton(): Instance
  initSingleton?: Profiled<(...args: unknown[]) => Promise<Instance>>
}

function wrapBackendCall(backend: Backend, profiler: Profiler, fallbackName: string): () => void {
  if (!backend || typeof backend.call !== "function" || backend.call.__profiled) return () => {}

  const original = backend.call.bind(backend)

  backend.call = function (inputBuffer: Uint8Array) {
    if (!profiler.isRecording) return original(inputBuffer)
    const opName = decodeMsgpackOpName(inputBuffer) ?? fallbackName
    return profiler.runSpan(opName, "wasm", () => original(inputBuffer))
  }

  backend.call.__profiled = true
  return () => {
    backend.call = original
  }
}

export async function installWasmInterceptor(profiler: Profiler): Promise<() => void> {
  const restores: (() => void)[] = []

  await bestEffort(
    "unknown",
    (async () => {
      const bbMod = (await import("@aztec-foundation/bb.js")) as unknown as Partial<
        Record<"BarretenbergSync" | "Barretenberg", Singleton>
      >
      const singletons: [Singleton | undefined, string][] = [
        [bbMod.BarretenbergSync, "bb_sync"],
        [bbMod.Barretenberg, "bb_async"],
      ]

      for (const [Class, fallbackName] of singletons) {
        if (!Class) continue

        bestEffortSync(
          "unknown",
          () => {
            const existing = Class.getSingleton()
            if (existing?.backend)
              restores.push(wrapBackendCall(existing.backend, profiler, fallbackName))
          },
          undefined,
        )

        if (Class.initSingleton && !Class.initSingleton.__profiled) {
          const orig = Class.initSingleton.bind(Class)
          Class.initSingleton = async (...args: unknown[]) => {
            const inst = await orig(...args)
            if (inst?.backend) restores.push(wrapBackendCall(inst.backend, profiler, fallbackName))
            return inst
          }
          Class.initSingleton.__profiled = true
          restores.push(() => {
            Class.initSingleton = orig
          })
        }
      }
    })(),
  )

  return () => restores.forEach((r) => r())
}

function wrapTeeSigner<T extends object>(signer: T, profiler: Profiler): T {
  if (!signer || typeof signer !== "object" || (signer as Profiled<T>).__profiled) return signer
  const facade = new Proxy(signer, {
    get(target, prop, receiver) {
      if (prop === "__profiled") return true
      const value: unknown = Reflect.get(target, prop, receiver)
      if (typeof value !== "function" || typeof prop !== "string") return value
      return function (this: unknown, ...args: unknown[]) {
        if (!profiler.isRecording) return value.apply(target, args)
        return profiler.runSpan(prop, "tee", () => value.apply(target, args))
      }
    },
  })
  return facade
}

export async function installTeeInterceptor(profiler: Profiler): Promise<() => void> {
  const install = async (): Promise<() => void> => {
    const sdk = await import("@obsidion/sdk")
    const proto: { setTeeSigner: Profiled<ServiceBase["setTeeSigner"]> } | undefined =
      sdk.ServiceBase?.prototype
    if (!proto || typeof proto.setTeeSigner !== "function" || proto.setTeeSigner.__profiled) {
      return () => {}
    }
    const original = proto.setTeeSigner
    proto.setTeeSigner = function (this: ServiceBase, signer) {
      return original.call(this, signer ? wrapTeeSigner(signer, profiler) : signer)
    }
    proto.setTeeSigner.__profiled = true
    console.info("[profiler] wrapped tee: signer facade installed on ServiceBase.setTeeSigner")
    return () => {
      proto.setTeeSigner = original
    }
  }
  return (await bestEffort("unknown", install())) ?? (() => {})
}

type OracleCallback = Record<string, unknown>

interface Artifact {
  name?: string
  functionName?: string
  contractName?: string
}

type Execute = Profiled<
  (
    this: unknown,
    input: unknown,
    artifact: Artifact | undefined,
    callback: OracleCallback | undefined,
    ...rest: unknown[]
  ) => unknown
>

interface SimulatorProto {
  executeUserCircuit?: Execute
  executeProtocolCircuit?: Execute
}

function wrapOracleCallback(
  callback: OracleCallback | undefined,
  profiler: Profiler,
): OracleCallback | undefined {
  if (!callback || typeof callback !== "object") return callback

  const wrapped: OracleCallback = {}
  for (const key of Object.keys(callback)) {
    const original = callback[key]
    if (typeof original !== "function") {
      wrapped[key] = original
      continue
    }
    wrapped[key] = function (this: unknown, ...args: unknown[]) {
      if (!profiler.isRecording) return original.apply(this, args)
      return profiler.runSpan(key, "oracle", () => original.apply(this, args))
    }
  }
  return wrapped
}

export function installSimulatorInterceptorFromPXE(
  pxe: { simulator?: object },
  profiler: Profiler,
): () => void {
  const restores: (() => void)[] = []

  const sim = pxe?.simulator
  if (!sim) return () => {}

  const simProto: SimulatorProto | null = Object.getPrototypeOf(sim)
  if (!simProto) return () => {}

  if (
    typeof simProto.executeUserCircuit === "function" &&
    !simProto.executeUserCircuit.__profiled
  ) {
    const original = simProto.executeUserCircuit
    simProto.executeUserCircuit = function (this: unknown, input, artifact, callback, ...rest) {
      if (!profiler.isRecording) return original.call(this, input, artifact, callback, ...rest)
      const name = artifact?.name ?? artifact?.functionName ?? "circuit"
      const contract = artifact?.contractName ?? ""
      const label = contract ? `${contract}:${name}` : name
      const wrappedCallback = wrapOracleCallback(callback, profiler)
      return profiler.runSpan(label, "sim", () =>
        original.call(this, input, artifact, wrappedCallback, ...rest),
      )
    }
    simProto.executeUserCircuit.__profiled = true
    restores.push(() => {
      simProto.executeUserCircuit = original
    })
  }

  if (
    typeof simProto.executeProtocolCircuit === "function" &&
    !simProto.executeProtocolCircuit.__profiled
  ) {
    const original = simProto.executeProtocolCircuit
    simProto.executeProtocolCircuit = function (this: unknown, input, artifact, callback, ...rest) {
      if (!profiler.isRecording) return original.call(this, input, artifact, callback, ...rest)
      const label = artifact?.name ?? "protocol_circuit"
      const wrappedCallback =
        callback && typeof callback === "object" ? wrapOracleCallback(callback, profiler) : callback
      return profiler.runSpan(label, "sim", () =>
        original.call(this, input, artifact, wrappedCallback, ...rest),
      )
    }
    simProto.executeProtocolCircuit.__profiled = true
    restores.push(() => {
      simProto.executeProtocolCircuit = original
    })
  }

  return () => restores.forEach((r) => r())
}
