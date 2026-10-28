import { describe, expect, it } from "vitest"
import { describe as describeMarkdown } from "../src/build/prerenderEntry"
import { renderShell } from "../src/build/prerenderPlugin"
import { DOC_PAGES } from "../src/docs/docs"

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
  it("renders every route, the home page and not-found without a window", async () => {
    const { prerenderHome, prerenderNotFound, prerenderRoutes } = await import(
      "../src/build/prerenderEntry"
    )
    const routes = prerenderRoutes()
    expect(routes.map((r) => r.path)).toEqual(Object.keys(DOC_PAGES))
    for (const route of routes) expect(route.html).toContain("dlw-doc-nav__link")
    expect(prerenderHome()).toContain("dlw-main")
    expect(prerenderNotFound()).toContain("Page not found")
  })
})
