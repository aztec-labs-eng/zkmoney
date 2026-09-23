import { describe, expect, it } from "vitest"
import {
  describe as describeMarkdown,
  prerenderHome,
  prerenderNotFound,
  prerenderRoutes,
} from "../src/prerenderEntry"
import {
  HOME_DESCRIPTION,
  HOME_TITLE,
  renderShell,
  renderSite,
  siteOrigins,
} from "../src/prerenderPlugin"
import { DOC_PAGES } from "../src/docs"

const TEMPLATE = `<!DOCTYPE html>
<html lang="en">
  <head>
    <title>Download zk.money Desktop</title>
    <meta
      name="description"
      content="original"
    />
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`

describe("the derived meta description", () => {
  it("takes the opening paragraph, not the heading", () => {
    expect(describeMarkdown("# Trust model\n\nWhat zk.money protects.\n\nMore.")).toBe(
      "What zk.money protects.",
    )
  })

  it("flattens links, emphasis and review comments", () => {
    expect(describeMarkdown("# T\n\n<!-- TODO -->\nSee [Privacy](/docs/privacy) and **this**.")).toBe(
      "See Privacy and this.",
    )
  })

  it("truncates on a word boundary, never mid-word", () => {
    // 6-character words, so a hard 155-character cut would land inside one.
    const long = describeMarkdown(`# T\n\n${"alpha ".repeat(40)}`)
    expect(long.length).toBeLessThanOrEqual(156)
    expect(long.endsWith("…")).toBe(true)
    // Every word that survived is whole.
    for (const word of long.slice(0, -1).trim().split(" ")) expect(word).toBe("alpha")
  })

  it("skips code fences", () => {
    expect(describeMarkdown("# T\n\n```text\ndiagram\n```\n\nReal opening.")).toBe("Real opening.")
  })
})

describe("the prerendered shell", () => {
  const html = renderShell(TEMPLATE, {
    title: "Trust model — zk.money",
    description: 'A "quoted" & <angled> summary',
    canonical: "https://docs.zk.money/docs/trust",
    body: "<h1>Trust model</h1>",
  })

  it("replaces the title and description rather than appending", () => {
    expect(html).toContain("<title>Trust model — zk.money</title>")
    expect(html).not.toContain("Download zk.money Desktop")
    expect(html).not.toContain('content="original"')
  })

  it("escapes the description it injects", () => {
    expect(html).toContain("&quot;quoted&quot; &amp; &lt;angled&gt;")
  })

  it("puts the rendered body inside #root, where React will replace it", () => {
    expect(html).toContain('<div id="root"><h1>Trust model</h1></div>')
  })

  it("adds a canonical link, and noindex only when asked", () => {
    expect(html).toContain('<link rel="canonical" href="https://docs.zk.money/docs/trust" />')
    expect(html).not.toContain("noindex")
    const missing = renderShell(TEMPLATE, { title: "t", description: "d", body: "", noindex: true })
    expect(missing).toContain('<meta name="robots" content="noindex" />')
  })
})

describe("the prerender entry", () => {
  it("renders every route, the home page and not-found without a window", () => {
    const routes = prerenderRoutes()
    expect(routes.map((r) => r.path)).toEqual(Object.keys(DOC_PAGES))
    for (const route of routes) expect(route.html).toContain("dlw-doc-nav__home")
    expect(prerenderHome()).toContain("dlw-main")
    expect(prerenderNotFound()).toContain("Page not found")
  })
})

const PRODUCTION = { download: "https://download.zk.money", docs: "https://docs.zk.money" }
const STAGING = {
  download: "https://download.staging.zk.money",
  docs: "https://docs.staging.zk.money",
}

describe("the site origins", () => {
  it("default to the production hosts", () => {
    expect(siteOrigins({})).toEqual(PRODUCTION)
  })

  it("are overridden one at a time, so neither follows the other", () => {
    expect(siteOrigins({ VITE_DOWNLOAD_ORIGIN: STAGING.download })).toEqual({
      ...PRODUCTION,
      download: STAGING.download,
    })
    expect(siteOrigins({ VITE_SITE_ORIGIN: STAGING.docs })).toEqual({
      ...PRODUCTION,
      docs: STAGING.docs,
    })
    expect(
      siteOrigins({ VITE_DOWNLOAD_ORIGIN: STAGING.download, VITE_SITE_ORIGIN: STAGING.docs }),
    ).toEqual(STAGING)
  })
})

describe("the emitted site", () => {
  const pages = { routes: prerenderRoutes(), home: prerenderHome(), notFound: prerenderNotFound() }
  const canonicalOf = (html: string) => html.match(/<link rel="canonical" href="([^"]*)" \/>/)?.[1]

  it("writes one file per route beside the download page, not-found and the crawler files", () => {
    const files = renderSite(TEMPLATE, pages, PRODUCTION)
    expect([...files.keys()]).toEqual([
      "index.html",
      ...Object.keys(DOC_PAGES).map((path) => `${path.slice(1)}/index.html`),
      "not-found.html",
      "robots.txt",
      "sitemap.xml",
      "llms.txt",
      "llms-full.txt",
    ])
  })

  it("canonicalises the download page to the download origin and every route to the docs origin", () => {
    for (const origins of [PRODUCTION, STAGING]) {
      const files = renderSite(TEMPLATE, pages, origins)
      const home = files.get("index.html")!
      expect(home).toContain(`<title>${HOME_TITLE}</title>`)
      expect(home).toContain(`content="${HOME_DESCRIPTION}"`)
      expect(canonicalOf(home)).toBe(`${origins.download}/`)
      for (const [path, page] of Object.entries(DOC_PAGES)) {
        const html = files.get(`${path.slice(1)}/index.html`)!
        expect(html).toContain(`<title>${page.title}</title>`)
        expect(html).toContain(`content="${describeMarkdown(page.markdown)}"`)
        expect(canonicalOf(html)).toBe(`${origins.docs}${path}`)
      }
      // The legal pages are top-level on the docs origin, not under /docs.
      expect(canonicalOf(files.get("terms/index.html")!)).toBe(`${origins.docs}/terms`)
      expect(canonicalOf(files.get("privacy-policy/index.html")!)).toBe(
        `${origins.docs}/privacy-policy`,
      )
      expect(canonicalOf(files.get("not-found.html")!)).toBeUndefined()
    }
  })

  it("keeps the two origins apart when only one is overridden", () => {
    const files = renderSite(TEMPLATE, pages, { ...PRODUCTION, docs: STAGING.docs })
    expect(canonicalOf(files.get("index.html")!)).toBe(`${PRODUCTION.download}/`)
    expect(canonicalOf(files.get("docs/index.html")!)).toBe(`${STAGING.docs}/docs`)
    expect(files.get("index.html")).not.toContain(STAGING.docs)
    for (const path of Object.keys(DOC_PAGES)) {
      expect(files.get(`${path.slice(1)}/index.html`)).not.toContain(PRODUCTION.download)
    }
  })

  it("lists the download root and every route in the sitemap, each on its own origin", () => {
    const files = renderSite(TEMPLATE, pages, STAGING)
    const locs = [...files.get("sitemap.xml")!.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1])
    expect(locs).toEqual([
      `${STAGING.download}/`,
      ...Object.keys(DOC_PAGES).map((path) => `${STAGING.docs}${path}`),
    ])
    expect(files.get("robots.txt")).toContain(`Sitemap: ${STAGING.docs}/sitemap.xml`)
    expect(files.get("llms.txt")).toContain(`(${STAGING.docs}/docs)`)
    expect(files.get("llms.txt")).not.toContain(STAGING.download)
  })

  it("refuses to emit a site whose route table is empty", () => {
    expect(() => renderSite(TEMPLATE, { ...pages, routes: [] }, PRODUCTION)).toThrow(
      /refusing to emit/,
    )
  })
})
