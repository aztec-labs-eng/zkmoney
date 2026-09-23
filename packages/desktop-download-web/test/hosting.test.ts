import { getTransformedRoutes, type HasField, type Route } from "@vercel/routing-utils"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { DOC_PAGES, resolveRoute } from "../src/docs"
import {
  describe as describeMarkdown,
  prerenderHome,
  prerenderNotFound,
  prerenderRoutes,
} from "../src/prerenderEntry"
import {
  HOME_DESCRIPTION,
  HOME_TITLE,
  NOT_FOUND_TITLE,
  renderSite,
  siteOrigins,
} from "../src/prerenderPlugin"

/**
 * The deployment as Vercel serves it. `vercel build` turns vercel.json into a route list through
 * @vercel/routing-utils — redirects and headers first, then `handle: filesystem`, then rewrites —
 * and this file evaluates that list, in that order, over the files the prerender emits. The
 * evaluator covers only what the config uses: a source regex, a host condition, a redirect, a
 * header, a rewrite with a filesystem check. Anything else throws so the model cannot go silently
 * stale.
 */

const ENVIRONMENTS = [
  { download: "download.zk.money", docs: "docs.zk.money" },
  { download: "download.staging.zk.money", docs: "docs.staging.zk.money" },
]
const OTHER_HOSTS = ["localhost", "desktop-download-web-pr-1-zkpassport.vercel.app"]
const ALL_HOSTS = [...ENVIRONMENTS.flatMap((e) => [e.download, e.docs]), ...OTHER_HOSTS]

const read = (file: string) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8")

const routes = ((): Route[] => {
  const { routes, error } = getTransformedRoutes(JSON.parse(read("../vercel.json")))
  if (error || !routes) throw new Error(`vercel.json: ${error?.message}`)
  return routes
})()

const files = renderSite(
  read("../index.html"),
  { routes: prerenderRoutes(), home: prerenderHome(), notFound: prerenderNotFound() },
  siteOrigins({}),
)

type Served = { status: number; location?: string; file?: string; headers: Record<string, string> }

function fileFor(path: string): string | undefined {
  const bare = path.replace(/^\//, "")
  const candidates = bare === "" ? ["index.html"] : [bare, `${bare}/index.html`]
  return candidates.find((f) => files.has(f))
}

function hostMatches(has: HasField, host: string): boolean {
  return has.every((cond) => {
    if (cond.type !== "host") throw new Error(`unmodelled condition ${cond.type}`)
    if (typeof cond.value !== "string") throw new Error("unmodelled host matcher")
    // A `has` value is a regex matched against the whole host.
    return new RegExp(`^${cond.value}$`).test(host)
  })
}

function serve(host: string, path: string): Served {
  const headers: Record<string, string> = {}
  let current = path
  for (const route of routes) {
    if ("handle" in route) {
      if (route.handle !== "filesystem") throw new Error(`unmodelled phase ${route.handle}`)
      const file = fileFor(current)
      if (file) return { status: 200, file, headers }
      continue
    }
    if (route.has && !hostMatches(route.has, host)) continue
    if (route.missing || route.methods || route.transforms) throw new Error("unmodelled route")
    if (!new RegExp(route.src, route.caseSensitive ? "" : "i").test(current)) continue
    if (route.headers) Object.assign(headers, route.headers)
    if (route.status) return { status: route.status, location: route.headers?.Location, headers }
    if (route.dest) {
      current = route.dest
      if (!route.check) throw new Error("unmodelled rewrite without a filesystem check")
      const file = fileFor(current)
      if (file) return { status: 200, file, headers }
    }
    if (!route.continue) break
  }
  return { status: 404, headers }
}

/** What a client that follows redirects ends up with, and the path it ends on. */
function fetch(host: string, path: string): Served & { path: string; html?: string } {
  let current = path
  for (let hop = 0; hop < 3; hop++) {
    const served = serve(host, current)
    if (served.location === undefined)
      return { ...served, path: current, html: served.file && files.get(served.file) }
    expect(served.location.startsWith("/"), "a redirect stays on its host").toBe(true)
    current = served.location
  }
  throw new Error(`${host}${path}: too many redirects`)
}

const head = (html: string, tag: RegExp) => html.match(tag)?.[1]
const title = (html: string) => head(html, /<title>([\s\S]*?)<\/title>/)
const canonical = (html: string) => head(html, /<link rel="canonical" href="([^"]*)" \/>/)
const description = (html: string) => head(html, /<meta name="description" content="([^"]*)" \/>/)
const h1 = (html: string) => head(html, /<h1[^>]*>([\s\S]*?)<\/h1>/)

/** The title the app renders once it mounts at this URL. */
function mountedTitle(host: string, path: string): string {
  const route = resolveRoute(path, host)
  return route.kind === "doc"
    ? route.page.title
    : route.kind === "download"
    ? HOME_TITLE
    : NOT_FOUND_TITLE
}

describe("vercel.json as Vercel evaluates it", () => {
  it("puts the docs-root redirects before the filesystem and the not-found rewrite after it", () => {
    const filesystem = routes.findIndex(
      (route) => "handle" in route && route.handle === "filesystem",
    )
    const redirects = routes.flatMap((route, i) =>
      !("handle" in route) && route.status === 308 ? [i] : [],
    )
    const rewrites = routes.flatMap((route, i) => (!("handle" in route) && route.dest ? [i] : []))
    expect(redirects).toHaveLength(ENVIRONMENTS.length)
    for (const i of redirects) expect(i).toBeLessThan(filesystem)
    for (const i of rewrites) expect(i).toBeGreaterThan(filesystem)
  })
})

describe("the root of each host", () => {
  it("redirects a docs host permanently to its own docs index", () => {
    for (const environment of ENVIRONMENTS) {
      expect(serve(environment.docs, "/")).toMatchObject({ status: 308, location: "/docs" })
    }
  })

  it("serves the download page on a download host, a preview and localhost, with no redirect", () => {
    for (const host of [...ENVIRONMENTS.map((e) => e.download), ...OTHER_HOSTS]) {
      const served = fetch(host, "/")
      expect(served).toMatchObject({ status: 200, path: "/", file: "index.html" })
      expect(title(served.html!)).toBe(HOME_TITLE)
      expect(canonical(served.html!)).toBe("https://download.zk.money/")
      expect(description(served.html!)).toBe(HOME_DESCRIPTION)
    }
  })

  it("lands a docs host's visitor on the docs index, with docs metadata in the static head", () => {
    for (const environment of ENVIRONMENTS) {
      const served = fetch(environment.docs, "/")
      expect(served).toMatchObject({ status: 200, path: "/docs", file: "docs/index.html" })
      expect(title(served.html!)).toBe(DOC_PAGES["/docs"].title)
      expect(h1(served.html!)).toBe("Overview")
      expect(canonical(served.html!)).toBe("https://docs.zk.money/docs")
      expect(description(served.html!)).toBe(describeMarkdown(DOC_PAGES["/docs"].markdown))
      expect(description(served.html!)).not.toBe(HOME_DESCRIPTION)
    }
  })
})

describe("every route on every host", () => {
  it("serves each doc from its own file, canonical on the docs host, legal pages at the top level", () => {
    for (const host of ALL_HOSTS) {
      for (const path of Object.keys(DOC_PAGES)) {
        const served = fetch(host, path)
        expect(served, `${host}${path}`).toMatchObject({
          status: 200,
          path,
          file: `${path.slice(1)}/index.html`,
        })
        expect(canonical(served.html!)).toBe(`https://docs.zk.money${path}`)
        expect(title(served.html!)).toBe(DOC_PAGES[path].title)
      }
    }
    expect(canonical(fetch("docs.zk.money", "/terms").html!)).toBe("https://docs.zk.money/terms")
    expect(canonical(fetch("docs.zk.money", "/privacy-policy").html!)).toBe(
      "https://docs.zk.money/privacy-policy",
    )
  })

  it("agrees with what the app renders once it mounts, so the static head never describes another page", () => {
    for (const host of ALL_HOSTS) {
      for (const path of ["/", ...Object.keys(DOC_PAGES), "/nope"]) {
        const served = fetch(host, path)
        expect(title(served.html!), `${host}${path}`).toBe(mountedTitle(host, served.path))
      }
    }
  })

  it("answers an unknown path with the noindex'd not-found body on every host", () => {
    for (const host of ALL_HOSTS) {
      const served = fetch(host, "/nope")
      expect(served).toMatchObject({ status: 200, path: "/nope", file: "not-found.html" })
      expect(served.html).toContain('<meta name="robots" content="noindex" />')
      expect(canonical(served.html!)).toBeUndefined()
    }
  })

  it("leaves a missing hashed asset a real 404, so it cannot be cached as HTML", () => {
    for (const host of ALL_HOSTS) {
      const served = serve(host, "/assets/index-missing.js")
      expect(served).toMatchObject({ status: 404 })
      expect(served.headers["Cache-Control"]).toContain("immutable")
      expect(served.file).toBeUndefined()
    }
  })
})
