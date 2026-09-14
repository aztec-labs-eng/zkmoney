import { currentOperation } from "./operation.js"

/** The error every abort gate throws. Callers match it by `name`, so it stays a plain `Error`. */
export function makeAbortError(): Error {
  const e = new Error("AbortError")
  e.name = "AbortError"
  return e
}

/** The one abort gate: throws `AbortError` when the live operation's signal has fired. */
export function throwIfAborted(): void {
  if (currentOperation()?.abortController.signal.aborted) {
    throw makeAbortError()
  }
}

/** Waits on `promise` unless `signal` fires first, in which case it rejects with `AbortError`. */
export function awaitUnlessAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(makeAbortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(makeAbortError())
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort))
  })
}

export function makePaylinkPreDispatchAbortError(): Error {
  const e = new Error("AbortError")
  e.name = "AbortError"
  Object.defineProperty(e, "__paylinkPreDispatch", {
    value: true,
    enumerable: false,
    writable: false,
    configurable: false,
  })
  return e
}

export function isPaylinkPreDispatchAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err as { __paylinkPreDispatch?: boolean }).__paylinkPreDispatch === true
  )
}
