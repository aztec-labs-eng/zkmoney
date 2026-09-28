import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM, VirtualConsole } from "jsdom"
import { describe, expect, it } from "vitest"

const html = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../index.html"),
  "utf-8",
)

interface BeaconCall {
  url: string
  init: { method?: string; keepalive?: boolean; credentials?: string; headers?: Record<string, string>; body?: string }
}

/** Loads the landing page at `url`; inline scripts run during parse, so calls are settled on return. */
function load(url: string, fetchImpl?: () => unknown) {
  const fetchCalls: BeaconCall[] = []
  const pageErrors: string[] = []
  const virtualConsole = new VirtualConsole()
  // jsdom reports both uncaught page exceptions and its not-implemented navigation here; only the
  // former fail the assertions below.
  virtualConsole.on("jsdomError", (err) => pageErrors.push(String(err)))
  new JSDOM(html, {
    url,
    runScripts: "dangerously",
    virtualConsole,
    beforeParse(window) {
      ;(window as unknown as { fetch: unknown }).fetch = (u: string, init: BeaconCall["init"]) => {
        if (fetchImpl) return fetchImpl()
        fetchCalls.push({ url: u, init })
        return Promise.resolve({ ok: true })
      }
    },
  })
  return {
    fetchCalls,
    uncaught: pageErrors.filter((e) => !e.includes("Not implemented")),
  }
}

/** Runs the page's script against a stand-in location, to see where it sends the visitor. */
function hop(url: string): string | undefined {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]
  const { hostname, pathname, hash } = new URL(url)
  let target: string | undefined
  const location = { hostname, pathname, hash, replace: (to: string) => (target = to) }
  new Function("location", "fetch", script)(location, () => Promise.resolve())
  return target
}

describe("paylink landing hop", () => {
  it("opens the prod wallet only from the prod domain", () => {
    expect(hop("https://paylink.zk.money/claim#frag")).toBe("https://wallet.zk.money/link#frag")
    expect(hop("https://paylink.zk.money/request#frag")).toBe(
      "https://wallet.zk.money/request#frag",
    )
  })

  it("opens the staging wallet from every other host, where its metrics go too", () => {
    for (const host of ["paylink.test.zk.money", "localhost", "preview-abc.vercel.app"]) {
      expect(hop(`https://${host}/claim#frag`)).toBe("https://wallet.staging.zk.money/link#frag")
      expect(hop(`https://${host}/request#frag`)).toBe(
        "https://wallet.staging.zk.money/request#frag",
      )
    }
  })

  it("goes nowhere without a fragment or off the paylink paths", () => {
    expect(hop("https://paylink.zk.money/claim")).toBeUndefined()
    expect(hop("https://paylink.zk.money/#frag")).toBeUndefined()
  })
})

describe("paylink landing beacon", () => {
  it("reports an identifier-free view: path + static version only, credentials omitted", () => {
    const { fetchCalls, uncaught } = load("https://paylink.zk.money/claim#supersecretfragment")
    expect(uncaught).toEqual([])
    expect(fetchCalls).toHaveLength(1)
    const [call] = fetchCalls
    expect(call.url).toBe("https://wallet.zk.money/svc/usage/events")
    expect(call.init.method).toBe("POST")
    expect(call.init.keepalive).toBe(true)
    expect(call.init.credentials).toBe("omit")
    // text/plain keeps the request CORS-simple — no preflight racing the redirect.
    expect(call.init.headers).toEqual({ "content-type": "text/plain" })
    expect(JSON.parse(call.init.body!)).toEqual({
      event: "paylink_landing_view",
      platform: "paylink-web",
      app_version: "1",
      props: { path: "/claim" },
    })
    // The bearer fragment must never appear anywhere in the request.
    expect(JSON.stringify(fetchCalls)).not.toContain("supersecretfragment")
  })

  it("reports /request with its own path prop", () => {
    const { fetchCalls } = load("https://paylink.zk.money/request#frag")
    expect(fetchCalls).toHaveLength(1)
    expect(JSON.parse(fetchCalls[0].init.body!).props).toEqual({ path: "/request" })
  })

  it("stays silent off the paylink paths", () => {
    const { fetchCalls } = load("https://paylink.zk.money/#frag")
    expect(fetchCalls).toHaveLength(0)
  })

  it("routes every non-prod host to staging analytics", () => {
    for (const host of ["paylink.test.zk.money", "localhost", "preview-abc.vercel.app"]) {
      const { fetchCalls } = load(`https://${host}/claim#frag`)
      expect(fetchCalls[0]?.url).toBe("https://wallet.staging.zk.money/svc/usage/events")
    }
  })

  it("a throwing fetch never breaks the page script", () => {
    const { uncaught } = load("https://paylink.zk.money/claim#frag", () => {
      throw new Error("fetch unavailable")
    })
    expect(uncaught).toEqual([])
  })
})
