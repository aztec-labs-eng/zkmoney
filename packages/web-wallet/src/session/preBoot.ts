import { useLayoutEffect } from "react"
import {
  createPath,
  useNavigate,
  type NavigateFunction,
  type Navigator,
  type To,
} from "react-router-dom"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"

/**
 * Taps the pre-boot screen takes for the wallet. "Create Account" waits for the landing the wallet
 * then shows, which runs it once. A route change is the wallet's router's to make: at once when it
 * is up, else as it starts. A site's call to action taps for the visitor through the first URL's
 * `?flow=`: `create` is "Create Account", then "Add passkey" on the Home it lands on;
 * `tag` opens the own-tag sheet, with `&tag=` as the text it opens on.
 */
export interface PreBoot {
  /**
   * `create`: "Create Account" waits for the wallet. `passkey`: "Add passkey" waits for the drawn
   * tag's Home. `ownTag`: the own-tag sheet waits for the landing. `left`: the screen navigated away.
   */
  readonly taps: ReadonlyStore<{
    create: boolean
    passkey: boolean
    ownTag: boolean
    left: boolean
  }>
  setCreate(on: boolean): void
  /** Takes the tap, so it runs once. */
  takeCreate(): boolean
  /** Takes the "Add passkey" tap, so the passkey sheet opens once. */
  takePasskey(): boolean
  /** Takes the own-tag tap, so the sheet opens once, with the link's `tag` as typed. */
  takeOwnTag(): { tag?: string } | undefined
  /** The pre-boot screen's router: its links and navigations become the wallet's. */
  readonly navigator: Navigator
  /** Before the wallet's router first reads the URL. */
  applyNavigation(): void
  /** Inside the wallet's router: from here on the pre-boot screen navigates through it. */
  bind(navigate: NavigateFunction): () => void
}

const pathOf = (to: To) => (typeof to === "string" ? to : createPath(to))

/** The routes the pre-boot landing stands in for. */
const LANDING = ["/", "/claim"]

export function createPreBoot(search = ""): PreBoot {
  const params = new URLSearchParams(search)
  const flow = params.get("flow")
  const ownTagText = params.get("tag") ?? undefined
  const taps = memoryStore({
    create: flow === "create",
    passkey: flow === "create",
    ownTag: flow === "tag",
    left: false,
  })
  let pending: { to: string; replace: boolean } | undefined
  let appNavigate: NavigateFunction | undefined
  const leaveTo = (to: To, replace: boolean) => {
    const path = pathOf(to)
    // The landing linking to itself stays up; the wallet still takes the route.
    if (!(LANDING.includes(location.pathname) && LANDING.includes(path)))
      taps.update((t) => ({ ...t, left: true }))
    if (appNavigate) appNavigate(path, { replace })
    else pending = { to: path, replace }
  }
  return {
    taps: taps.readonly,
    setCreate: (create) => taps.update((t) => ({ ...t, create })),
    takeCreate() {
      const { create } = taps.get()
      taps.update((t) => ({ ...t, create: false }))
      return create
    },
    takePasskey() {
      const { passkey } = taps.get()
      taps.update((t) => ({ ...t, passkey: false }))
      return passkey
    },
    takeOwnTag() {
      const { ownTag } = taps.get()
      taps.update((t) => ({ ...t, ownTag: false }))
      return ownTag ? { tag: ownTagText } : undefined
    },
    navigator: {
      createHref: pathOf,
      push: (to) => leaveTo(to, false),
      replace: (to) => leaveTo(to, true),
      go: () => {},
    },
    applyNavigation() {
      if (!pending) return
      if (pending.replace) history.replaceState(null, "", pending.to)
      else history.pushState(null, "", pending.to)
      pending = undefined
    },
    bind(navigate) {
      appNavigate = navigate
      return () => {
        if (appNavigate === navigate) appNavigate = undefined
      }
    },
  }
}

/** Inside the wallet's router: hands the pre-boot screen the wallet's navigation. */
export function PreBootRouterBridge({ preBoot }: { preBoot: PreBoot }): null {
  const navigate = useNavigate()
  useLayoutEffect(() => preBoot.bind(navigate), [preBoot, navigate])
  return null
}
