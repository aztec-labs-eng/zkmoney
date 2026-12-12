import { useCallback, useState } from "react"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import copy from "@obsidion/wallet-features/card/card.copy"

/** A button's async action: whether it runs, and the words of its last failure. Component state only. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const run = useCallback(async <T>(action: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true)
    setError(undefined)
    try {
      return await action()
    } catch (e) {
      setError(errorCopy(e) ?? copy.failed)
      return undefined
    } finally {
      setBusy(false)
    }
  }, [])
  return { busy, error, run }
}
