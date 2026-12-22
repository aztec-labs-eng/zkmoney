import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { createContext, useContext } from "react"
import { tabStash } from "../platform/storage/tabStash"
import { sinceLoad } from "../platform/wallClock"
import { afterAnimations } from "../ui/parts/afterAnimations"

export type BootHold = { inShell: boolean; covers: boolean; label?: string }

export interface BootScreen {
  readonly firstScreen: ReadonlyStore<boolean>
  hold(copy: BootHold): () => void
}

const rootShowsText = () => {
  const root = document.getElementById("root")
  return (root?.innerText ?? root?.textContent ?? "").trim() !== ""
}

const SPLASH_MAX_WAIT_MS = 3_000

export function createBootScreen(): BootScreen {
  const mounted: BootHold[] = []
  let painted: string | undefined
  let shown = false
  const firstScreen = memoryStore(false)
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

  const releaseSplash = () => {
    const since = sinceLoad()
    delete document.body.dataset.bootCovers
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
