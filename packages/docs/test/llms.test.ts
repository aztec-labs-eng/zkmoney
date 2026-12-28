import { describe, expect, it } from "vitest"
import { docPages } from "../src/docs"
import { describe as describeMarkdown, llmsFull, llmsIndex, robotsTxt } from "../src/llms"

const ORIGIN = "https://docs.zk.money"

describe("the derived description", () => {
  it("takes the opening paragraph, not the heading", () => {
    expect(describeMarkdown("# Trust model\n\nWhat zk.money protects.\n\nMore.")).toBe(
      "What zk.money protects.",
    )
  })

  it("flattens links, emphasis and review comments", () => {
    expect(
      describeMarkdown("# T\n\n<!-- TODO -->\nSee [Privacy](/docs/privacy) and **this**."),
    ).toBe("See Privacy and this.")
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

describe("the crawler files", () => {
  const [index, trust] = docPages({ faq: false }).filter((page) =>
    ["index", "trust"].includes(page.id),
  )
  const pages = [
    { page: index, markdown: "# Overview\n\nWhat it is." },
    { page: trust, markdown: "# Services and risks\n\nWho can do what." },
  ]

  it("index every page under its sidebar group, with its description", () => {
    const text = llmsIndex(pages, ORIGIN)
    expect(text).toContain(
      "## Overview\n\n- [Overview](https://docs.zk.money/docs.md): What it is.",
    )
    expect(text).toContain(
      "## About the system\n\n- [Services and risks](https://docs.zk.money/docs/trust.md): Who can do what.",
    )
    expect(text).toContain("(https://docs.zk.money/llms-full.txt)")
  })

  it("open with key facts that link to the pages holding the figures", () => {
    const text = llmsIndex(pages, ORIGIN)
    expect(text.indexOf("## Key facts")).toBeLessThan(text.indexOf("## Overview"))
    expect(text).toContain("(https://docs.zk.money/docs/limits)")
    expect(text).toContain("(https://docs.zk.money/docs/fees)")
  })

  it("nests desktop guides without nesting the next local tool", () => {
    const local = docPages({ faq: false })
      .filter(({ nav }) => nav.group === "Run zk.money locally")
      .map((page) => ({ page, markdown: "" }))
    expect(llmsIndex(local, ORIGIN)).toContain(
      [
        "- Desktop app",
        "  - [What is the desktop app?](https://docs.zk.money/docs/desktop-app.md)",
        "  - [Run the desktop app](https://docs.zk.money/docs/desktop.md)",
        "  - [How the desktop app works](https://docs.zk.money/docs/how-it-works.md)",
        "- [How to run an enclave](https://docs.zk.money/docs/run-an-enclave.md)",
      ].join("\n"),
    )
  })

  it("carry every page's markdown in full, each under its URL", () => {
    const text = llmsFull(pages, ORIGIN)
    expect(text).toBe(
      "<!-- https://docs.zk.money/docs -->\n\n# Overview\n\nWhat it is.\n" +
        "\n---\n\n" +
        "<!-- https://docs.zk.money/docs/trust -->\n\n# Services and risks\n\nWho can do what.\n",
    )
  })

  it("point crawlers at the sitemap", () => {
    expect(robotsTxt(ORIGIN)).toContain("Sitemap: https://docs.zk.money/sitemap.xml")
  })
})
