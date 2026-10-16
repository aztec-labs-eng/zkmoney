export interface AsyncRecordSnapshot<T> {
  records: T[] | null
  unavailable: boolean
}

const RETRY_MS = 5_000

/** Shares one storage read and subscription while a source has observers. */
export function asyncRecordSource<T>(
  read: () => Promise<T[]>,
  listen: (refresh: () => void) => () => void,
) {
  let snapshot: AsyncRecordSnapshot<T> = { records: null, unavailable: false }
  const listeners = new Set<() => void>()
  let disconnect: (() => void) | undefined
  const publish = (next: AsyncRecordSnapshot<T>) => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  const connect = () => {
    let active = true
    let reading = false
    let dirty = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      if (!active) return
      clearTimeout(retry)
      if (reading) {
        dirty = true
        return
      }
      reading = true
      void (async () => {
        do {
          dirty = false
          try {
            const records = await read()
            if (!active) return
            if (!dirty) publish({ records, unavailable: false })
          } catch {
            if (!active) return
            if (!dirty) {
              publish({ ...snapshot, unavailable: true })
              if (active && !dirty) retry = setTimeout(refresh, RETRY_MS)
            }
          }
        } while (active && dirty)
        reading = false
      })()
    }
    const unsubscribe = listen(refresh)
    refresh()
    return () => {
      active = false
      clearTimeout(retry)
      unsubscribe()
    }
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      if (listeners.size === 1) disconnect = connect()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          disconnect?.()
          disconnect = undefined
          snapshot = { records: null, unavailable: false }
        }
      }
    },
  }
}
