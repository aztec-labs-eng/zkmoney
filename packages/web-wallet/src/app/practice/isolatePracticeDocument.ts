import { preparePracticeNavigation } from "./practiceNavigation"

export function isolatePracticeDocument() {
  preparePracticeNavigation()
  const policy = document.createElement("meta")
  policy.httpEquiv = "Content-Security-Policy"
  policy.content =
    "connect-src 'none'; worker-src 'none'; frame-src 'none'; form-action 'none'; object-src 'none'; img-src 'self' data: blob:; font-src 'self' data:"
  document.head.append(policy)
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
