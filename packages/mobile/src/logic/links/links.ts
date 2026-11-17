import type { EngineClient } from "../engineClient/engineClient"

/** What the app needs of the native links module, so a test can stand in for it. */
export interface LinksNative {
  open(): Promise<string | null>
  openInBrowser(): Promise<void>
  addListener(event: "onLink", listener: () => void): { remove(): void }
}

/**
 * Hands each universal link the app is opened with to the page, once the page has loaded. The page
 * opens it as the state's `openLink`, which no screen draws yet, so the web wallet then takes it in
 * Safari too. The link itself never reaches JavaScript.
 */
export function openLinks(
  engine: Pick<EngineClient, "getState" | "subscribe">,
  native: LinksNative,
): void {
  // A link can arrive before the page loads, or before the app listens, so the page's first
  // state opens one.
  let waiting = true
  const open = () => {
    if (!waiting || !engine.getState()) return
    waiting = false
    void native.open().then(
      (reply) => {
        if (reply !== null) void native.openInBrowser()
      },
      // The page could not read it, which the web wallet can.
      () => void native.openInBrowser(),
    )
  }
  engine.subscribe(open)
  native.addListener("onLink", () => {
    waiting = true
    open()
  })
  open()
}
