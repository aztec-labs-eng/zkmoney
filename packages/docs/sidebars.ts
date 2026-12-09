import type { SidebarsConfig } from "@docusaurus/plugin-content-docs"
import { fileURLToPath } from "node:url"
import { faqVisible } from "./src/content"
import { docNav, docPages } from "./src/docs"
import { showDrafts } from "./src/env"

const CONTENT_DIR = fileURLToPath(new URL("./content", import.meta.url))

const pages = docPages({ faq: faqVisible(CONTENT_DIR, { showDrafts: showDrafts(process.env) }) })

/** One sidebar, one category per group of the page table in src/docs.ts. */
const sidebars: SidebarsConfig = {
  docs: docNav(pages).map(({ group, items }) => ({
    type: "category" as const,
    label: group,
    collapsible: false,
    items: items.map((item) => ({ type: "doc" as const, id: item.id, label: item.label })),
  })),
}

export default sidebars
