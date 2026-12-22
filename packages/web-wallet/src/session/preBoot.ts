import { useLayoutEffect } from "react"
import {
  createPath,
  useNavigate,
  type NavigateFunction,
  type Navigator,
  type To,
} from "react-router-dom"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"

export interface PreBoot {
  readonly taps: ReadonlyStore<{
    create: boolean
    passkey: boolean
    ownTag: boolean
    left: boolean
  }>
  setCreate(on: boolean): void
  takeCreate(): boolean
  takePasskey(): boolean
  takeOwnTag(): { tag?: string } | undefined
  readonly navigator: Navigator
  applyNavigation(): void
  bind(navigate: NavigateFunction): () => void
}

const pathOf = (to: To) => (typeof to === "string" ? to : createPath(to))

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

export function PreBootRouterBridge({ preBoot }: { preBoot: PreBoot }): null {
  const navigate = useNavigate()
  useLayoutEffect(() => preBoot.bind(navigate), [preBoot, navigate])
  return null
}
