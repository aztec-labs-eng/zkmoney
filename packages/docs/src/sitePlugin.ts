import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import type { LoadContext, Plugin } from "@docusaurus/types"
import { writeFaqDoc } from "./content"
import type { DocPage } from "./docs"
import type { FaqRenderOptions } from "./faq"
import { llmsFull, llmsIndex, robotsTxt } from "./llms"
import { SITE_ORIGIN } from "./site"

export type SitePluginOptions = {
  pages: DocPage[]
  faq: FaqRenderOptions
}

export default function sitePlugin(context: LoadContext, options: SitePluginOptions): Plugin {
  const contentDir = join(context.siteDir, "content")
  return {
    name: "zkmoney-site",
    getPathsToWatch() {
      return [join(contentDir, "faq.json")]
    },
    async loadContent() {
      writeFaqDoc(contentDir, options.faq)
    },
    async postBuild({ outDir }) {
      const missing = ["/", ...options.pages.map((page) => page.path)]
        .map((path) => join(outDir, path, "index.html"))
        .filter((file) => !existsSync(file))
        .map((file) => relative(outDir, file))
      if (missing.length > 0) throw new Error(`The build wrote no ${missing.join(", ")}`)
      copyFileSync(join(outDir, "404.html"), join(outDir, "not-found.html"))
      const pages = options.pages.map((page) => ({
        page,
        markdown: readFileSync(join(contentDir, `${page.id}.md`), "utf8"),
      }))
      writeFileSync(join(outDir, "robots.txt"), robotsTxt(SITE_ORIGIN))
      writeFileSync(join(outDir, "llms.txt"), llmsIndex(pages, SITE_ORIGIN))
      writeFileSync(join(outDir, "llms-full.txt"), llmsFull(pages, SITE_ORIGIN))
    },
  }
}
