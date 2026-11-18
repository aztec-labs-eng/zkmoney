import assert from "node:assert/strict"
import { test } from "node:test"
import { openLinks, type LinksNative } from "./links.ts"

const LOADED = { build: "b", network: "sandbox", wallet: "loading", threads: true, prover: "wasm" }

/**
 * The page and the native module, driven by the test. `links` is what iOS opened the app with;
 * `browser` the links Safari took.
 */
function phone({ loaded = false, links = [] as string[], pageAnswers = true } = {}) {
  let state: object | undefined = loaded ? LOADED : undefined
  const listeners = new Set<() => void>()
  let arrive = () => {}
  let read: string | undefined
  const browser: string[] = []
  const native: LinksNative = {
    open() {
      read = links.shift()
      if (read === undefined) return Promise.resolve(null)
      return pageAnswers
        ? Promise.resolve('{"ok":true,"value":{"kind":"paylink"}}')
        : Promise.reject(new Error("not loaded"))
    },
    openInBrowser() {
      if (read !== undefined) browser.push(read)
      read = undefined
      return Promise.resolve()
    },
    addListener(_event, listener) {
      arrive = listener
      return { remove() {} }
    },
  }
  const engine = {
    getState: () => state as never,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  return {
    engine,
    native,
    browser,
    load() {
      state = { ...LOADED }
      for (const listener of listeners) listener()
    },
    link(url: string) {
      links.push(url)
      arrive()
    },
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

test("opens a link that cold-started the app once the page loads, and only once", async () => {
  const app = phone({ links: ["https://zk.money/p#a"] })
  openLinks(app.engine, app.native)
  await settle()
  assert.deepEqual(app.browser, [])
  app.load()
  app.load()
  await settle()
  assert.deepEqual(app.browser, ["https://zk.money/p#a"])
})

test("opens each link a running app is opened with", async () => {
  const app = phone({ loaded: true })
  openLinks(app.engine, app.native)
  app.link("https://zk.money/p#a")
  await settle()
  app.link("https://zk.money/r#b")
  await settle()
  assert.deepEqual(app.browser, ["https://zk.money/p#a", "https://zk.money/r#b"])
})

test("hands the web wallet a link the page could not read", async () => {
  const app = phone({ loaded: true, pageAnswers: false })
  openLinks(app.engine, app.native)
  app.link("https://zk.money/p#a")
  await settle()
  assert.deepEqual(app.browser, ["https://zk.money/p#a"])
})
