import type { OpenedLink } from "@obsidion/mobile-engine/protocol"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { createLinks } from "../../../src/logic/links/links.ts"
import { followOpenedLinks, type LinksNative } from "../../../src/logic/links/opened.ts"

const STATE = { build: "b", network: "staging", wallet: "loading", threads: true, prover: "wasm" }

/** What the page answers for each link the tests open. A paylink's id is per page life. */
function answer(url: string, life: number): OpenedLink {
  const path = new URL(url).pathname
  if (path === "/p" || path === "/link") return { kind: "paylink", id: `${life}:${url}` }
  if (path.startsWith("/pay/")) return { kind: "pay", tag: path.slice("/pay/".length) }
  if (path === "/r") return { kind: "request", id: `${life}:${url}` }
  if (path === "/s") return { kind: "split", id: `${life}:${url}` }
  if (path === "/connect") return { kind: "connect" }
  return { kind: "unknown" }
}

/**
 * The phone: the page, which the test loads, ends and reloads, and the native module, which holds
 * links as `LinkInbox` does. `browser` holds the links the browser took.
 */
function phone({ loaded = false } = {}) {
  let state: object | undefined = loaded ? STATE : undefined
  let life = loaded ? 1 : 0
  let answers = true
  const engineListeners = new Set<() => void>()
  let arrive = () => {}
  let pending: string | undefined
  let current: string | undefined
  const browser: string[] = []
  const asked: string[] = []
  const native: LinksNative = {
    async open() {
      const url = pending ?? current
      if (url === undefined) return null
      asked.push(url)
      // The page reads the link, and a newer one can arrive meanwhile.
      await Promise.resolve()
      if (!state || !answers) throw new Error("the wallet page has not loaded")
      if (pending === url) {
        pending = undefined
        current = url
      } else if (pending !== undefined || current !== url) return null
      return JSON.stringify({ ok: true, value: answer(url, life) })
    },
    async done() {
      current = undefined
    },
    async openInBrowser() {
      if (current !== undefined) browser.push(current)
      current = undefined
    },
    addListener(_event, listener) {
      arrive = listener
      return { remove() {} }
    },
  }
  const engine = {
    getState: () => state as never,
    subscribe(listener: () => void) {
      engineListeners.add(listener)
      return () => void engineListeners.delete(listener)
    },
  }
  const post = (next: object | undefined) => {
    state = next
    for (const listener of engineListeners) listener()
  }
  return {
    engine,
    native,
    browser,
    asked,
    held: () => pending ?? current,
    load() {
      life++
      post({ ...STATE })
    },
    /** iOS or Android ended the page's process. */
    end: () => post(undefined),
    /** The page posts another state, as it does many times in one life. */
    update: () => post({ ...STATE, wallet: "ready" }),
    /** The page can't answer, as while it has no entry on `window` yet. */
    refuse: (refusing = true) => void (answers = !refusing),
    link(url: string) {
      pending = url
      arrive()
    },
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

/** The app's entry to a link's sheet, and what the page dropped. */
function claims() {
  const dropped: string[] = []
  return {
    links: createLinks(
      (id) => dropped.push(id),
      () => {},
    ),
    dropped,
  }
}

test("a link that cold-starts the app waits for the page, then opens once", async () => {
  const app = phone()
  const { links } = claims()
  followOpenedLinks(app.engine, links, app.native)
  app.link("https://wallet.dev.zk.money/link#a")
  await settle()
  assert.equal(links.get(), undefined)
  assert.deepEqual(app.asked, [])
  app.load()
  await settle()
  app.update()
  await settle()
  assert.equal(links.get()?.id, "1:https://wallet.dev.zk.money/link#a")
  assert.deepEqual(app.asked, ["https://wallet.dev.zk.money/link#a"])
})

test("a running app opens each link where it goes", async () => {
  const app = phone({ loaded: true })
  const { links } = claims()
  const opened = followOpenedLinks(app.engine, links, app.native)
  app.link("https://dev.zk.money/p#a")
  await settle()
  assert.equal(links.get()?.id, "1:https://dev.zk.money/p#a")
  app.link("https://dev.zk.money/pay/leo")
  await settle()
  assert.deepEqual(opened.get(), { kind: "send", tag: "leo" })
  app.link("https://dev.zk.money/r#b")
  await settle()
  assert.equal(opened.get(), undefined)
  assert.deepEqual(links.get(), {
    kind: "request",
    id: "1:https://dev.zk.money/r#b",
    openInBrowser: links.get()?.openInBrowser,
    onClose: links.get()?.onClose,
  })
  app.link("https://dev.zk.money/connect#c")
  await settle()
  assert.deepEqual(opened.get(), { kind: "missing", feature: "connect" })
  app.link("https://dev.zk.money/somewhere#d")
  await settle()
  assert.equal(opened.get(), undefined)
  assert.deepEqual(app.browser, ["https://dev.zk.money/somewhere#d"])
  assert.equal(app.held(), undefined)
})

test("a link that arrives while the page reads another opens after it", async () => {
  const app = phone({ loaded: true })
  const { links } = claims()
  const opened = followOpenedLinks(app.engine, links, app.native)
  app.link("https://dev.zk.money/p#a")
  app.link("https://dev.zk.money/pay/leo")
  await settle()
  await settle()
  assert.deepEqual(opened.get(), { kind: "send", tag: "leo" })
  assert.equal(app.held(), "https://dev.zk.money/pay/leo")
})

test("a reply for a link that a newer one replaced opens nothing, not even the browser", async () => {
  const app = phone({ loaded: true })
  const { links } = claims()
  const opened = followOpenedLinks(app.engine, links, app.native)
  app.link("https://dev.zk.money/r#a")
  await settle()
  app.link("https://dev.zk.money/somewhere#b")
  app.link("https://dev.zk.money/connect#c")
  await settle()
  await settle()
  assert.deepEqual(app.browser, [])
  assert.deepEqual(opened.get(), { kind: "missing", feature: "connect" })
  assert.equal(app.held(), "https://dev.zk.money/connect#c")
})

test("a newer link of another kind closes the claim sheet, and the phone keeps the newer link", async () => {
  const app = phone({ loaded: true })
  const { links, dropped } = claims()
  const opened = followOpenedLinks(app.engine, links, app.native)
  app.link("https://dev.zk.money/p#a")
  await settle()
  app.link("https://dev.zk.money/connect#b")
  await settle()
  assert.equal(links.get(), undefined)
  assert.deepEqual(dropped, ["1:https://dev.zk.money/p#a"])
  assert.deepEqual(opened.get(), { kind: "missing", feature: "connect" })
  assert.equal(app.held(), "https://dev.zk.money/connect#b")
})

test("a request link's sheet replaces the claim sheet, and the phone keeps the request link", async () => {
  const app = phone({ loaded: true })
  const { links, dropped } = claims()
  followOpenedLinks(app.engine, links, app.native)
  app.link("https://dev.zk.money/p#a")
  await settle()
  app.link("https://dev.zk.money/r#b")
  await settle()
  assert.equal(links.get()?.kind, "request")
  assert.deepEqual(dropped, ["1:https://dev.zk.money/p#a"])
  assert.equal(app.held(), "https://dev.zk.money/r#b")
  links.get()?.openInBrowser?.()
  await settle()
  assert.deepEqual(app.browser, ["https://dev.zk.money/r#b"])
  assert.equal(links.get(), undefined)
  assert.equal(app.held(), undefined)
})

test("a split link's sheet replaces the request link's, and the browser can take the split link", async () => {
  const app = phone({ loaded: true })
  const { links, dropped } = claims()
  followOpenedLinks(app.engine, links, app.native)
  app.link("https://dev.zk.money/r#a")
  await settle()
  app.link("https://dev.zk.money/s#b")
  await settle()
  assert.equal(links.get()?.kind, "split")
  assert.deepEqual(dropped, ["1:https://dev.zk.money/r#a"])
  assert.equal(app.held(), "https://dev.zk.money/s#b")
  links.get()?.openInBrowser?.()
  await settle()
  assert.deepEqual(app.browser, ["https://dev.zk.money/s#b"])
  assert.equal(links.get(), undefined)
  assert.equal(app.held(), undefined)
})

test("a link of another kind leaves a claim Wallet carries running", async () => {
  const app = phone({ loaded: true })
  const { links, dropped } = claims()
  followOpenedLinks(app.engine, links, app.native)
  app.link("https://dev.zk.money/p#a")
  await settle()
  links.carry("1:https://dev.zk.money/p#a")
  app.link("https://dev.zk.money/connect#b")
  await settle()
  assert.equal(links.get()?.id, "1:https://dev.zk.money/p#a")
  assert.deepEqual(dropped, [])
})

test("a reloaded page gets the open paylink again, and the phone keeps holding it", async () => {
  const app = phone({ loaded: true })
  const { links, dropped } = claims()
  followOpenedLinks(app.engine, links, app.native)
  app.link("https://dev.zk.money/p#a")
  await settle()
  app.end()
  app.load()
  await settle()
  assert.equal(links.get()?.id, "2:https://dev.zk.money/p#a")
  assert.deepEqual(dropped, ["1:https://dev.zk.money/p#a"])
  assert.equal(app.held(), "https://dev.zk.money/p#a")
  links.close("2:https://dev.zk.money/p#a")
  await settle()
  assert.equal(app.held(), undefined)
})

test("a page that can't answer leaves the link held for its next load", async () => {
  const app = phone({ loaded: true })
  const { links } = claims()
  followOpenedLinks(app.engine, links, app.native)
  app.refuse()
  app.link("https://dev.zk.money/p#a")
  await settle()
  assert.equal(links.get(), undefined)
  assert.equal(app.held(), "https://dev.zk.money/p#a")
  app.end()
  app.refuse(false)
  app.load()
  await settle()
  assert.equal(links.get()?.id, "2:https://dev.zk.money/p#a")
})

test("closing the claim sheet, or the browser taking a paylink, has the phone forget it and the sheet close", async () => {
  const app = phone({ loaded: true })
  const { links } = claims()
  followOpenedLinks(app.engine, links, app.native)
  app.link("https://dev.zk.money/p#a")
  await settle()
  links.close("1:https://dev.zk.money/p#a")
  await settle()
  assert.equal(app.held(), undefined)
  app.link("https://dev.zk.money/p#b")
  await settle()
  links.get()?.openInBrowser?.()
  await settle()
  assert.deepEqual(app.browser, ["https://dev.zk.money/p#b"])
  assert.equal(app.held(), undefined)
  assert.equal(links.get(), undefined)
})

test("a newer paylink's sheet keeps the link the older one closed over", async () => {
  const app = phone({ loaded: true })
  const { links, dropped } = claims()
  followOpenedLinks(app.engine, links, app.native)
  app.link("https://dev.zk.money/p#a")
  await settle()
  app.link("https://dev.zk.money/p#b")
  await settle()
  assert.deepEqual(dropped, ["1:https://dev.zk.money/p#a"])
  assert.equal(app.held(), "https://dev.zk.money/p#b")
})

test("done and openInBrowser forget a connect or a pay link", async () => {
  const app = phone({ loaded: true })
  const { links } = claims()
  const opened = followOpenedLinks(app.engine, links, app.native)
  app.link("https://dev.zk.money/connect#a")
  await settle()
  opened.openInBrowser()
  await settle()
  assert.equal(opened.get(), undefined)
  assert.deepEqual(app.browser, ["https://dev.zk.money/connect#a"])
  app.link("https://dev.zk.money/pay/leo")
  await settle()
  opened.done()
  await settle()
  assert.equal(opened.get(), undefined)
  assert.equal(app.held(), undefined)
  assert.deepEqual(app.browser, ["https://dev.zk.money/connect#a"])
})

test("while held, as in the demo, a link waits on the phone and opens once released", async () => {
  const app = phone({ loaded: true })
  const { links } = claims()
  const opened = followOpenedLinks(app.engine, links, app.native)
  opened.hold(true)
  app.link("https://dev.zk.money/p#a")
  await settle()
  assert.deepEqual(app.asked, [])
  opened.hold(false)
  await settle()
  assert.equal(links.get()?.id, "1:https://dev.zk.money/p#a")
})

test("a reply that comes back once the demo started waits for the demo to end", async () => {
  const app = phone({ loaded: true })
  const { links } = claims()
  const opened = followOpenedLinks(app.engine, links, app.native)
  await settle()
  app.link("https://dev.zk.money/p#a")
  opened.hold(true)
  await settle()
  assert.deepEqual(app.asked, ["https://dev.zk.money/p#a"])
  assert.equal(links.get(), undefined)
  assert.equal(app.held(), "https://dev.zk.money/p#a")
  opened.hold(false)
  await settle()
  assert.equal(links.get()?.id, "1:https://dev.zk.money/p#a")
})

test("nothing in the app reads a link from React Native's Linking, which hears it too", () => {
  const app = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
  const sources = [
    join(app, "App.tsx"),
    ...readdirSync(join(app, "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => join(app, "src", file)),
  ]
  const reads = /getInitialURL|addEventListener\(\s*["']url["']|useURL|useLinkingURL|expo-linking/
  assert.deepEqual(
    sources.filter((file) => reads.test(readFileSync(file, "utf8"))),
    [],
  )
})
