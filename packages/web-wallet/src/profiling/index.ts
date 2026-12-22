// eslint-disable-next-line local/barrel -- ZKM-1668
import { service, type Service } from "@obsidion/front-core"
import { WalletError, bestEffortSync } from "@obsidion/core/errors"
import { appVersion } from "../lib/analytics"
import type { WebWalletConfig } from "../config/env"
import { sinceLoad, wallNow } from "../platform/wallClock"
import type { ScreenFlow } from "../ui/parts/useScreenFlow"
import {
  installFetchInterceptor,
  installWasmInterceptor,
  installSimulatorInterceptorFromPXE,
  installTeeInterceptor,
} from "./interceptors"
import { currentSpan, runInSpan, zoneAvailable, bindCurrentZone, type SpanContext } from "./context"
import type { Category, ProfileEnv, Profiled, ProfileRecord, ProfileReport } from "./types"

export type { Category, ProfileRecord, ProfileReport, ProfileEnv } from "./types"

type Fields = Record<string, unknown>

type Method = Profiled<(this: unknown, ...args: unknown[]) => unknown> & { __zoneBound?: true }

interface WalletParts {
  node?: Fields
  aztecNode?: Fields
  pxe?: Fields & { simulator?: object }
}

const isFields = (value: unknown): value is Fields => !!value && typeof value === "object"
const isMethod = (value: unknown): value is Method => typeof value === "function"

const SKIP: ReadonlySet<string> = new Set([
  "constructor",
  "toString",
  "toJSON",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "then",
  "catch",
  "finally",
  "log",
  "warn",
  "error",
  "debug",
  "info",
  "verbose",
  "trace",
  "dispose",
  "destroy",
  "on",
  "off",
  "once",
  "emit",
  "addListener",
  "removeListener",
  "addEventListener",
  "removeEventListener",
])

function collectMethods(target: object): string[] {
  const seen = new Set<string>()
  let obj: object | null = target
  while (obj && obj !== Object.prototype) {
    for (const name of Object.getOwnPropertyNames(obj)) {
      if (SKIP.has(name) || name.startsWith("_")) continue
      if (typeof Object.getOwnPropertyDescriptor(obj, name)?.value === "function") seen.add(name)
    }
    obj = Object.getPrototypeOf(obj)
  }
  return [...seen]
}

function canObserveOwnWrites(target: Fields): boolean {
  const key = "__profilerProbe"
  const probe = () => {}
  const observe = () => {
    target[key] = probe
    const observed = target[key] === probe
    delete target[key]
    return observed
  }
  return bestEffortSync("unknown", observe, false)
}

function wrapStagedFinalizer(arg: unknown, profiler: Profiler): unknown {
  if (!isFields(arg) || !isMethod(arg.finalize)) return arg
  if (Object.getPrototypeOf(arg) !== Object.prototype) return arg
  if (arg.finalize.__profiled) return arg
  const original = arg.finalize
  const finalize: Method = (...a) => profiler.runSpan("finalize", "tee", () => original(...a))
  finalize.__profiled = true
  return { ...arg, finalize }
}

function prepareArgs(args: unknown[], profiler: Profiler): unknown[] {
  return args.map((a) => {
    if (isMethod(a) && !a.__zoneBound) return bindCurrentZone(a)
    return wrapStagedFinalizer(a, profiler)
  })
}

function wrapAllMethods(target: Fields, category: Category, profiler: Profiler): () => void {
  const restores: (() => void)[] = []
  const methods = collectMethods(target)
  const wrappedNames: string[] = []

  if (!canObserveOwnWrites(target)) {
    console.info(
      `[profiler] skipped ${category}: writes not observable through reads, not safe to wrap in place`,
    )
    return () => {}
  }

  for (const name of methods) {
    const original = target[name]
    if (!isMethod(original) || original.__profiled) continue

    const wrapped: Method = function (this: unknown, ...args: unknown[]) {
      if (!profiler.isRecording) return original.apply(this, args)
      return profiler.runSpan(name, category, () =>
        original.apply(this, prepareArgs(args, profiler)),
      )
    }
    wrapped.__profiled = true
    bestEffortSync(
      "unknown",
      () => {
        try {
          target[name] = wrapped
        } catch (error) {
          throw new WalletError("unknown", `${category}.${name}`, { cause: error })
        }
        wrappedNames.push(name)
        restores.push(() => {
          target[name] = original
        })
      },
      undefined,
    )
  }

  console.info(
    `[profiler] wrapped ${category} (${wrappedNames.length} methods):`,
    wrappedNames.slice(0, 10).join(", ") + (wrappedNames.length > 10 ? ", ..." : ""),
  )
  return () => restores.forEach((r) => r())
}

function profilingFacade(target: Fields, category: Category, profiler: Profiler): Fields {
  const existing = profiler.facades.get(target)
  if (existing) return existing
  const facade = new Proxy(target, {
    get(t, prop, receiver) {
      const value: unknown = Reflect.get(t, prop, receiver)
      if (!isMethod(value) || typeof prop !== "string" || SKIP.has(prop) || prop.startsWith("_")) {
        return value
      }
      const name = prop
      return function (this: unknown, ...args: unknown[]) {
        if (!profiler.isRecording) return value.apply(t, args)
        return profiler.runSpan(name, category, () => value.apply(t, prepareArgs(args, profiler)))
      }
    },
  })
  profiler.facades.set(target, facade)
  return facade
}

function isQueueLike(obj: Fields): boolean {
  try {
    return typeof obj.get === "function" && typeof obj.put === "function"
  } catch {
    return false
  }
}

function captureEnv(config: WebWalletConfig | undefined): ProfileEnv {
  return {
    network: config?.network ?? "",
    nodeUrl: config?.nodeUrl ?? "",
    appVersion,
    origin: window.location.origin,
    userAgent: navigator.userAgent,
    zoneTracking: zoneAvailable(),
    proverEnabled: config?.proverEnabled ?? false,
    hardwareConcurrency: navigator.hardwareConcurrency ?? 0,
  }
}

class Profiler {
  private _recording = false
  private _origin = 0
  private _startedAt = 0
  private _name = ""
  private _records: ProfileRecord[] = []
  private _cleanups: (() => void)[] = []
  private _installed = false
  private _installPromise: Promise<void> | undefined
  private _config: WebWalletConfig | undefined
  private _instrumentedWallets = new WeakSet<object>()
  readonly facades = new WeakMap<object, Fields>()
  private _generation = 0

  get isRecording() {
    return this._recording
  }
  get isInstalled() {
    return this._installed
  }

  record(
    generation: number,
    id: string,
    parentId: string | null,
    name: string,
    category: Category,
    startAbsolute: number,
    duration: number,
    detail?: string,
    error?: boolean,
  ) {
    if (generation !== this._generation) return
    this._records.push({
      id,
      parentId,
      name,
      category,
      start: startAbsolute - this._origin,
      duration,
      detail,
      error,
    })
  }

  runSpan<T>(
    name: string,
    category: Category,
    fn: () => T | Promise<T>,
    detail?: string,
    parentOverride?: SpanContext | null,
  ): T | Promise<T> {
    if (!this._recording) return fn()

    const generation = this._generation
    const parent = parentOverride !== undefined ? parentOverride : currentSpan()
    const span: SpanContext = {
      id: crypto.randomUUID(),
      parentId: parent?.id ?? null,
      name,
      category,
    }
    const t0 = sinceLoad()

    const finalize = (error?: boolean) => {
      this.record(
        generation,
        span.id,
        span.parentId,
        name,
        category,
        t0,
        sinceLoad() - t0,
        detail,
        error,
      )
    }

    return runInSpan(span, () => {
      let result: T | Promise<T>
      try {
        result = fn()
      } catch (e) {
        finalize(true)
        throw e
      }
      if (result && typeof (result as { then?: unknown }).then === "function") {
        return (result as Promise<T>).then(
          (v) => {
            finalize()
            return v
          },
          (e) => {
            finalize(true)
            throw e
          },
        )
      }
      finalize()
      return result
    })
  }

  async install(config: WebWalletConfig) {
    this._config = config
    if (this._installed) return this._installPromise
    this._installed = true
    this._installPromise = (async () => {
      this._cleanups.push(installFetchInterceptor(this))
      this._cleanups.push(await installWasmInterceptor(this))
      this._cleanups.push(await installTeeInterceptor(this))
    })()
    return this._installPromise
  }

  span<T>(name: string, category: Category, fn: () => T | Promise<T>): T | Promise<T> {
    return this.runSpan(name, category, fn)
  }

  instrumentWallet(wallet: object) {
    if (!wallet || this._instrumentedWallets.has(wallet)) return
    this._instrumentedWallets.add(wallet)
    const parts = wallet as Fields & WalletParts

    const wrapped = new Set<object>()

    wrapped.add(wallet)
    this._cleanups.push(wrapAllMethods(parts, "wallet", this))

    const node = parts.node ?? parts.aztecNode
    if (node) {
      wrapped.add(node)
      this._cleanups.push(wrapAllMethods(node, "node", this))
    }

    const pxe = parts.pxe
    if (pxe) {
      wrapped.add(pxe)
      this._cleanups.push(wrapAllMethods(pxe, "pxe", this))

      if (pxe.simulator) wrapped.add(pxe.simulator)
      this._cleanups.push(installSimulatorInterceptorFromPXE(pxe, this))

      this.instrumentInternals(pxe, wrapped, 3)
    }
  }

  private instrumentInternals(root: Fields, alreadyWrapped: Set<object>, depth = 2) {
    if (depth <= 0) return
    for (const key of Object.getOwnPropertyNames(root)) {
      if (key.startsWith("_") || key === "log") continue
      let value: unknown
      try {
        value = root[key]
      } catch {
        continue
      }
      if (!isFields(value)) continue

      const methods = collectMethods(value)
      if (methods.length === 0) continue

      if (isQueueLike(value)) {
        alreadyWrapped.add(value)
        continue
      }

      if (!canObserveOwnWrites(value)) {
        const facade = profilingFacade(value, "store", this)
        bestEffortSync(
          "unknown",
          () => {
            try {
              root[key] = facade
            } catch (error) {
              throw new WalletError("unknown", key, { cause: error })
            }
            this._cleanups.push(() => {
              root[key] = value
            })
            console.info(
              `[profiler] facaded store .${key}: writes not observable, wrapped by reference`,
            )
          },
          undefined,
        )
        alreadyWrapped.add(value)
        continue
      }

      if (alreadyWrapped.has(value)) continue
      alreadyWrapped.add(value)
      this._cleanups.push(wrapAllMethods(value, "store", this))
      this.instrumentInternals(value, alreadyWrapped, depth - 1)
    }
  }

  start(name = "profile") {
    if (this._recording) return
    this._name = name
    this._origin = sinceLoad()
    this._startedAt = wallNow()
    this._records = []
    this._generation++
    this._recording = true
    console.info(
      `[profiler] Started: "${name}" — zone tracking: ${
        zoneAvailable() ? "on" : "OFF (every span will be a root)"
      }`,
    )
  }

  stop(): ProfileReport {
    if (!this._recording) {
      return { name: "", startedAt: 0, durationMs: 0, records: [], env: captureEnv(this._config) }
    }
    this._recording = false
    const durationMs = sinceLoad() - this._origin
    const report: ProfileReport = {
      name: this._name,
      startedAt: this._startedAt,
      durationMs,
      records: [...this._records],
      env: captureEnv(this._config),
    }
    console.info(
      `[profiler] Stopped: "${this._name}" — ${(durationMs / 1000).toFixed(2)}s, ` +
        `${report.records.length} spans`,
    )
    return report
  }

  download(report: ProfileReport) {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    const stamp = new Date(report.startedAt).toISOString().replace(/[:.]/g, "-")
    a.download = `profile-${report.env.network || "unknown"}-${report.name}-${stamp}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  uninstall() {
    this._cleanups.forEach((c) => c())
    this._cleanups = []
    this._installed = false
  }
}

function openProfilerFlow({
  profiler,
  config,
  wallet,
}: {
  profiler: Profiler
  config: WebWalletConfig
  wallet: Service<object>
}): ScreenFlow {
  return {
    start(signal) {
      void profiler.install(config)
      ;(window as unknown as { __profiler: Profiler }).__profiler = profiler
      const wrapping = service(
        "profiledWallet",
        { from: [wallet], retry: "manual" },
        async ([built]) => profiler.instrumentWallet(built),
      )
      signal.addEventListener("abort", () => wrapping.close(), { once: true })
    },
  }
}

export { Profiler, openProfilerFlow }
