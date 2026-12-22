import { PASSKEY_NATIVE_LOCKS, type PasskeyNativeLock } from "@obsidion/core/passkeyTelemetry"

export const NATIVE_PRINT_PATTERN = "^function NAME\\(\\)\\s*\\{\\s*\\[native code\\]\\s*\\}$"

export function printsNative(name: string, source: string): boolean {
  return new RegExp(NATIVE_PRINT_PATTERN.replace("NAME", name)).test(source.trim())
}

export const NATIVE_LOCK_KEY = "__zkMoneyNativeLock"

export const KEPT_PASSKEY_API_KEY = "__zkMoneyKeptPasskeyApi"

export type NativeLockCall = "create" | "get"

export const KEPT_WRAPPER_MARKERS: Readonly<Record<NativeLockCall, string>> = {
  create: "PASSKEY_CREATE",
  get: "PASSKEY_GET",
}

export type KeptPasskeyApi = (
  options?: CredentialCreationOptions | CredentialRequestOptions,
) => Promise<Credential | null>

export type NativeLockScope = {
  navigator?: { credentials?: object }
  PublicKeyCredential?: object
  [key: string]: unknown
}

export type NativeLockRecord = Partial<Record<string, PasskeyNativeLock>>

export function lockNativePasskeyApi(
  scope: NativeLockScope,
  pattern: string,
  key: string,
  keptKey: string,
  markers: Record<string, string>,
): NativeLockRecord {
  const record: NativeLockRecord = {}
  const kept: Record<string, unknown> = Object.create(null)
  const calls = ["create", "get"]
  const probes = [
    "isUserVerifyingPlatformAuthenticatorAvailable",
    "isConditionalMediationAvailable",
    "getClientCapabilities",
  ]
  try {
    const credentials = scope.navigator && scope.navigator.credentials
    const targets: [object | undefined, string[], boolean][] = [
      [credentials, calls, false],
      [scope.PublicKeyCredential, probes, true],
    ]
    const supported = !!credentials && !!scope.PublicKeyCredential
    const native = (name: string, value: unknown) =>
      typeof value === "function" &&
      new RegExp(pattern.replace("NAME", name)).test(Function.prototype.toString.call(value).trim())
    const wrapperSource = (fn: unknown): string | null => {
      try {
        return Function.prototype.toString.call(fn)
      } catch {
        return null
      }
    }
    for (const target of targets) {
      const container = target[0]
      const ownIsTheirs = target[2]
      for (const name of target[1]) {
        if (!supported || !container) {
          record[name] = "unsupported"
          continue
        }
        try {
          const own = Object.getOwnPropertyDescriptor(container, name)
          let accessor = own !== undefined && !("value" in own)
          let inherited: PropertyDescriptor | undefined
          let proto = Object.getPrototypeOf(container)
          while (proto) {
            const found = Object.getOwnPropertyDescriptor(proto, name)
            if (found) {
              if (!("value" in found)) accessor = true
              if (!inherited) inherited = found
            }
            proto = Object.getPrototypeOf(proto)
          }
          if (accessor) {
            record[name] = "skipped_accessor"
            const filed = markers[name]
              ? Object.getOwnPropertyDescriptor(container, "_" + name)
              : undefined
            const filedSource = filed && "value" in filed ? wrapperSource(filed.value) : null
            if (filedSource !== null && new RegExp("\\b" + markers[name] + "\\b").test(filedSource))
              kept[name] = filed!.value
            continue
          }
          const desc = own || inherited
          if (!desc) continue
          if (!ownIsTheirs && own && inherited && inherited.value !== own.value) {
            if (own.configurable && native(name, inherited.value)) {
              Object.defineProperty(container, name, {
                value: inherited.value,
                writable: false,
                configurable: false,
                enumerable: inherited.enumerable,
              })
              record[name] = "restored"
              const marker = markers[name]
              const source = marker ? wrapperSource(own.value) : null
              if (source !== null && new RegExp("\\b" + marker + "\\b").test(source))
                kept[name] = own.value
            } else {
              record[name] = "lost_race"
            }
            continue
          }
          if (typeof desc.value !== "function") continue
          if (!native(name, desc.value)) {
            record[name] = "lost_race"
            continue
          }
          Object.defineProperty(container, name, {
            value: desc.value,
            writable: false,
            configurable: false,
            enumerable: desc.enumerable,
          })
          record[name] = "applied"
        } catch {
          record[name] = "lost_race"
        }
      }
    }
  } catch {
    for (const name of calls.concat(probes)) if (!record[name]) record[name] = "lost_race"
  }
  Reflect.defineProperty(scope, key, {
    value: Object.freeze(record),
    writable: false,
    configurable: false,
    enumerable: false,
  })
  Reflect.defineProperty(scope, keptKey, {
    value: Object.freeze(kept),
    writable: false,
    configurable: false,
    enumerable: false,
  })
  return record
}

export function nativeLockScript(): string {
  const pattern = JSON.stringify(NATIVE_PRINT_PATTERN)
  const key = JSON.stringify(NATIVE_LOCK_KEY)
  const keptKey = JSON.stringify(KEPT_PASSKEY_API_KEY)
  const markers = JSON.stringify(KEPT_WRAPPER_MARKERS)
  return `(${lockNativePasskeyApi.toString()})(globalThis, ${pattern}, ${key}, ${keptKey}, ${markers})`
}

export function keptPasskeyApiFor(call: NativeLockCall): KeptPasskeyApi | undefined {
  try {
    const slot = Object.getOwnPropertyDescriptor(globalThis, KEPT_PASSKEY_API_KEY)
    const kept = slot && "value" in slot ? slot.value : undefined
    if (!kept || typeof kept !== "object") return undefined
    const entry = Object.getOwnPropertyDescriptor(kept, call)
    const value = entry && "value" in entry ? entry.value : undefined
    return typeof value === "function" ? (value as KeptPasskeyApi) : undefined
  } catch {
    return undefined
  }
}

export function nativeLockFor(call: NativeLockCall): PasskeyNativeLock | undefined {
  try {
    const record = (globalThis as Record<string, unknown>)[NATIVE_LOCK_KEY]
    const value =
      record && typeof record === "object" ? (record as Record<string, unknown>)[call] : undefined
    return (PASSKEY_NATIVE_LOCKS as readonly unknown[]).includes(value)
      ? (value as PasskeyNativeLock)
      : undefined
  } catch {
    return undefined
  }
}
