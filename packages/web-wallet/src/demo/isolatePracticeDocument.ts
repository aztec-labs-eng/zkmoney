import { preparePracticeNavigation } from "./practiceNavigation"

function volatileStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() {
      return entries.size
    },
    key: (index) => Array.from(entries.keys())[index] ?? null,
    getItem: (key) => entries.get(String(key)) ?? null,
    setItem: (key, value) => {
      entries.set(String(key), String(value))
    },
    removeItem: (key) => {
      entries.delete(String(key))
    },
    clear: () => entries.clear(),
  }
}

export function isolatePracticeDocument() {
  preparePracticeNavigation()
  const policy = document.createElement("meta")
  policy.httpEquiv = "Content-Security-Policy"
  policy.content =
    "connect-src 'none'; worker-src 'none'; frame-src 'none'; form-action 'none'; object-src 'none'; img-src 'self' data: blob:; font-src 'self' data:"
  document.head.append(policy)
  const hide = (host: object, key: string, value?: unknown) =>
    Object.defineProperty(host, key, { value, writable: false, configurable: false })
  hide(window, "localStorage", volatileStorage())
  hide(window, "sessionStorage", volatileStorage())
  for (const key of ["indexedDB", "caches", "ethereum", "BroadcastChannel", "SharedWorker"])
    hide(window, key)
  for (const key of [
    "credentials",
    "storage",
    "serviceWorker",
    "mediaDevices",
    "bluetooth",
    "usb",
    "hid",
    "serial",
    "share",
    "clipboard",
  ])
    hide(navigator, key)
  hide(window, "open", () => null)
  const markExternal = (link: HTMLAnchorElement) => {
    if (!link.hasAttribute("href") || (link.origin === location.origin && link.target !== "_blank"))
      return
    link.removeAttribute("href")
    link.removeAttribute("target")
    link.setAttribute("aria-disabled", "true")
    link.title = "External links are unavailable in the practice wallet."
    link.append(" (preview only)")
  }
  const observer = new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === "attributes" && change.target instanceof HTMLAnchorElement)
        markExternal(change.target)
      for (const node of change.addedNodes) {
        if (!(node instanceof Element)) continue
        if (node instanceof HTMLAnchorElement) markExternal(node)
        node.querySelectorAll<HTMLAnchorElement>("a[href]").forEach(markExternal)
      }
    }
  })
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["href", "target"],
  })
}
