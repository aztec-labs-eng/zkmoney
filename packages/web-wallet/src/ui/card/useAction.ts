import { useCallback, useState } from "react"

/** The value of an action that succeeded. A failed action has no result, and its error stays in `error`. */
export type Done<T> = { value: T }

/** Runs `then` only when the action succeeded: a failure keeps its panel and its error open. */
export const onSuccess =
  <T>(then: () => unknown) =>
  (result: Done<T> | undefined): unknown =>
    result ? then() : undefined

/** One user action at a time: its busy flag and the error it ended with. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(undefined)
  const run = useCallback(async <T>(task: () => Promise<T>): Promise<Done<T> | undefined> => {
    setBusy(true)
    setError(undefined)
    try {
      return { value: await task() }
    } catch (e) {
      setError(e)
      return undefined
    } finally {
      setBusy(false)
    }
  }, [])
  return { busy, error, run, clear: () => setError(undefined) }
}
