import type { SidebarsConfig } from "@docusaurus/plugin-content-docs"
import { fileURLToPath } from "node:url"
import { buildTarget } from "./src/buildTarget"
import { faqVisible } from "./src/content"
import { docNav, docPages, downloadPageHref } from "./src/docs"
import { showDrafts } from "./src/env"

const CONTENT_DIR = fileURLToPath(new URL("./content", import.meta.url))

const pages = docPages({ faq: faqVisible(CONTENT_DIR, { showDrafts: showDrafts(process.env) }) })

/** One sidebar, one category per group of the page table in src/docs.ts. */
const sidebars: SidebarsConfig = {
  docs: docNav(pages, downloadPageHref(buildTarget(process.env))).map(({ group, items }) => ({
    type: "category" as const,
    label: group,
    collapsible: false,
    items: items.map((item) =>
      item.kind === "doc"
        ? { type: "doc" as const, id: item.id, label: item.label }
        : { type: "link" as const, href: item.href, label: item.label },
    ),
  })),
}

export default sidebars
