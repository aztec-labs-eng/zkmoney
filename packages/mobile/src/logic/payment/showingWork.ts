/** What the switch needs of the native module (modules/wallet-engine/index.ts), which may lack it. */
export interface ShowingWorkNative {
  canShowWork?(): boolean
  changeShowingWork?(): void
}

/** Hears the app come to the front and leave it, as React Native's `AppState` tells it. */
export interface AppFront {
  addEventListener(type: "change", listener: (state: string) => void): { remove(): void }
}

export interface ShowingWork {
  /** Whether the phone lets the app show a payment while the person is away. */
  get(): boolean
  /** Hears it change, as the app comes back to the front. Returns the stop. */
  subscribe(listener: () => void): () => void
  /** Asks the person, or opens the phone's settings. The answer shows once the app is in front again. */
  change(): void
}

/**
 * Settings' switch for what the phone shows of a payment while the person is away from the app:
 * Live Activities on iOS, notifications on Android. Only the phone's settings change it, so it is
 * read again when something subscribes and each time the app comes back to the front. None when
 * the native module can't show a payment while the person is away.
 */
export function followShowingWork(
  native: ShowingWorkNative,
  front: AppFront,
): ShowingWork | undefined {
  if (!native.canShowWork || !native.changeShowingWork) return undefined
  const canShow = () => native.canShowWork?.() ?? false
  let shown = canShow()
  const listeners = new Set<() => void>()
  let stop: (() => void) | undefined
  const read = () => {
    const next = canShow()
    if (next === shown) return
    shown = next
    for (const listener of listeners) listener()
  }
  return {
    get: () => shown,
    subscribe(listener) {
      listeners.add(listener)
      if (!stop) {
        const subscription = front.addEventListener("change", (state) => {
          if (state === "active") read()
        })
        stop = () => subscription.remove()
        read()
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        stop?.()
        stop = undefined
      }
    },
    change: () => native.changeShowingWork?.(),
  }
}
