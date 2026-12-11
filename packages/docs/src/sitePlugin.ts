import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import type { LoadContext, Plugin } from "@docusaurus/types"
import { writeFaqDoc } from "./content"
import type { DocPage } from "./docs"
import { enclaveDefines } from "./enclaveDefines"
import type { FaqRenderOptions } from "./faq"
import { llmsFull, llmsIndex, robotsTxt } from "./llms"
import { SITE_ORIGIN } from "./site"

export type SitePluginOptions = {
  pages: DocPage[]
  faq: FaqRenderOptions
  /** The network the enclave-images table reads (src/enclaveImages.ts). */
  enclaveNetwork: "mainnet" | "testnet"
}

/**
 * The site's own build steps beside Docusaurus: the FAQ page from faq.json, the enclave-images
 * constants, and the files the CDN and crawlers read that Docusaurus does not write.
 */
export default function sitePlugin(context: LoadContext, options: SitePluginOptions): Plugin {
  const contentDir = join(context.siteDir, "content")
  return {
    name: "zkmoney-site",
    getPathsToWatch() {
      return [join(contentDir, "faq.json")]
    },
    // Rewrites the FAQ page when faq.json changes under the dev server; docusaurus.config.ts
    // writes it before the first load.
    async loadContent() {
      writeFaqDoc(contentDir, options.faq)
    },
    configureWebpack(config, _isServer, utils) {
      const { DefinePlugin } = utils.currentBundler.instance
      const plugins = [new DefinePlugin(enclaveDefines(options.enclaveNetwork))]
      if (config.mode !== "development") return { plugins }
      // The dev server reads workspace packages from source, whose imports name `.js` files.
      return {
        plugins,
        resolve: { conditionNames: ["source", "..."], extensionAlias: { ".js": [".ts", ".js"] } },
      }
    },
    async postBuild({ outDir }) {
      // The CDN serves a route from `<route>/index.html` (iac/websites/function), so a page the
      // build writes anywhere else would 404 behind it. Fail the build instead.
      const missing = ["/", ...options.pages.map((page) => page.path)]
        .map((path) => join(outDir, path, "index.html"))
        .filter((file) => !existsSync(file))
        .map((file) => relative(outDir, file))
      if (missing.length > 0) throw new Error(`The build wrote no ${missing.join(", ")}`)
      // The CDN serves not-found.html, with HTTP 404, for every path the bucket has no file for.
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
