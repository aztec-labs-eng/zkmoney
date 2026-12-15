/**
 * The boot screen index.html paints before any script runs, kept up while any `BootSplash` is
 * mounted. The wallet's entry builds one per page.
 */
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { createContext, useContext } from "react"
import { tabStash } from "../platform/storage/tabStash"
import { sinceLoad } from "../platform/wallClock"
import { afterAnimations } from "../ui/parts/afterAnimations"

/** One wait the boot screen stands for. `label` replaces the line index.html paints. */
export type BootHold = { inShell: boolean; covers: boolean; label?: string }

export interface BootScreen {
  /** The app has drawn its first screen, so a screen standing in for it must go. */
  readonly firstScreen: ReadonlyStore<boolean>
  /** Keeps the boot screen up for `copy` until the returned call. */
  hold(copy: BootHold): () => void
}

const rootShowsText = () => {
  const root = document.getElementById("root")
  return (root?.innerText ?? root?.textContent ?? "").trim() !== ""
}

/** Longest the splash waits, with no copy mounted, for the next screen to show anything. */
const SPLASH_MAX_WAIT_MS = 3_000

export function createBootScreen(): BootScreen {
  const mounted: BootHold[] = []
  // The line index.html painted, read at the first hold.
  let painted: string | undefined
  let shown = false
  const firstScreen = memoryStore(false)
  // A log-out's reload says so until the signed-out page shows its first screen.
  const showFirstScreen = () => {
    firstScreen.set(true)
    delete document.documentElement.dataset.loggingOut
    tabStash.remove("webwallet.loggingOut")
  }
  let watch: number | undefined
  let stopFade = () => {}

  const showSplash = () => {
    cancelAnimationFrame(watch ?? 0)
    stopFade()
    delete document.body.dataset.bootLeaving
    // Until the first screen, every wait is the boot screen; after it, a shell's wait keeps the
    // shell.
    const full = !shown || mounted.some((copy) => !copy.inShell)
    document.body.dataset.booting = full ? "full" : "shell"
    if (mounted.some((copy) => copy.covers)) document.body.dataset.bootCovers = ""
    else delete document.body.dataset.bootCovers
    const label = document.getElementById("boot-splash-label")
    if (label) {
      painted ??= label.textContent ?? ""
      label.textContent = [...mounted].reverse().find((copy) => copy.label)?.label ?? painted
    }
  }

  /**
   * The last copy has gone, but the next stage may still be a render or a redirect away from
   * showing anything. The splash stays until the page has text to show, then fades.
   */
  const releaseSplash = () => {
    const since = sinceLoad()
    delete document.body.dataset.bootCovers
    // Once this commit has settled, before it paints: a screen that replaced the last copy takes
    // over from a stand-in at once, so the two never show together. The stand-in hid the boot
    // screen, so it ends with no fade.
    queueMicrotask(() => {
      if (mounted.length > 0 || !rootShowsText()) return
      if (document.getElementById("pre-boot")?.hasChildNodes()) {
        cancelAnimationFrame(watch ?? 0)
        shown = true
        delete document.body.dataset.booting
        delete document.body.dataset.bootLeaving
      }
      showFirstScreen()
    })
    const look = () => {
      if (!rootShowsText() && sinceLoad() - since < SPLASH_MAX_WAIT_MS) {
        watch = requestAnimationFrame(look)
        return
      }
      shown = true
      showFirstScreen()
      document.body.dataset.bootLeaving = ""
      // The splash clears once its fade in index.html has ended.
      stopFade = afterAnimations(
        document.body,
        (target) => target.id === "boot-splash",
        () => {
          delete document.body.dataset.booting
          delete document.body.dataset.bootLeaving
        },
      )
    }
    watch = requestAnimationFrame(look)
  }

  return {
    firstScreen: firstScreen.readonly,
    hold(copy) {
      mounted.push(copy)
      showSplash()
      return () => {
        mounted.splice(mounted.indexOf(copy), 1)
        if (mounted.length > 0) showSplash()
        else releaseSplash()
      }
    },
  }
}

/** The wallet's entry provides its `BootScreen` to every splash under it. */
export const BootScreenContext = createContext<BootScreen | null>(null)

export function useBootScreen(): BootScreen {
  const screen = useContext(BootScreenContext)
  if (!screen)
    throw new WalletError("invariant", "A boot splash rendered outside the wallet's boot screen")
  return screen
}

export function useFirstScreenShown(): boolean {
  return useStore(useBootScreen().firstScreen)
}
