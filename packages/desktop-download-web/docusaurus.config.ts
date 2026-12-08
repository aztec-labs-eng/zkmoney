import { createRequire } from "node:module"
import { relative } from "node:path"
import { fileURLToPath } from "node:url"
import type * as Preset from "@docusaurus/preset-classic"
import type { Config } from "@docusaurus/types"
import { buildTarget } from "./src/buildTarget"
import { assertNoReviewComments, writeFaqDoc } from "./src/content"
import { docPages, downloadPageHref } from "./src/docs"
import { showDrafts } from "./src/env"
import { describe } from "./src/llms"
import sitePlugin from "./src/sitePlugin"
import { DOWNLOAD_ORIGIN, SITE_ORIGIN } from "./src/site"

const CONTENT_DIR = fileURLToPath(new URL("./content", import.meta.url))
// Inter, self-hosted, for body text. Headings stay in the design system's Sen.
const INTER_CSS = createRequire(import.meta.url).resolve("@fontsource-variable/inter")

const target = buildTarget(process.env)
if (target === "production") assertNoReviewComments(CONTENT_DIR)

const faqOptions = { showDrafts: showDrafts(process.env) }
const pages = docPages({ faq: writeFaqDoc(CONTENT_DIR, faqOptions) })
const pageByFile = new Map(pages.map((page) => [`${page.id}.md`, page]))
const downloadHref = downloadPageHref(target)

const config: Config = {
  title: "zk.money",
  favicon: "favicon.png",
  url: SITE_ORIGIN,
  baseUrl: "/",
  titleDelimiter: "—",
  onBrokenLinks: "throw",
  onBrokenAnchors: "throw",
  onDuplicateRoutes: "throw",
  customFields: { downloadHref },

  markdown: {
    // Plain CommonMark for .md, as the pages were written: raw HTML anchors, autolinks.
    format: "detect",
    hooks: { onBrokenMarkdownLinks: "throw" },
    // content/ holds prose only. Each page's route, tab title and sidebar label come from the page
    // table in src/docs.ts, and a page that is not in the table fails the build. The meta
    // description is the page's opening paragraph, as in llms.txt. src/theme/DocItem/Metadata
    // shows tab_title as is, without the site's suffix.
    async parseFrontMatter(params) {
      const result = await params.defaultParseFrontMatter(params)
      const file = relative(CONTENT_DIR, params.filePath)
      if (file.startsWith("..")) return result
      const page = pageByFile.get(file)
      if (!page) throw new Error(`content/${file} is not in the page table in src/docs.ts`)
      return {
        ...result,
        frontMatter: {
          ...result.frontMatter,
          slug: page.path,
          title: page.nav.label,
          sidebar_label: page.nav.label,
          tab_title: page.title,
          description: describe(params.fileContent),
        },
      }
    },
  },

  presets: [
    [
      "classic",
      {
        docs: {
          path: "content",
          routeBasePath: "/",
          sidebarPath: "./sidebars.ts",
          sidebarCollapsible: false,
          breadcrumbs: false,
        },
        blog: false,
        theme: {
          customCss: [
            INTER_CSS,
            "../design-system/fonts/fonts.css",
            "../design-system/src/styles/styles.css",
            "./src/css/custom.css",
          ],
        },
        sitemap: {
          ignorePatterns: ["/search"],
          // The root of this build is the download page, which is the download host's root.
          async createSitemapItems({ defaultCreateSitemapItems, ...params }) {
            const items = await defaultCreateSitemapItems(params)
            return items.map((item) =>
              item.url === `${SITE_ORIGIN}/` ? { ...item, url: `${DOWNLOAD_ORIGIN}/` } : item,
            )
          },
        },
      } satisfies Preset.Options,
    ],
  ],

  themes: [
    [
      "@easyops-cn/docusaurus-search-local",
      {
        hashed: true,
        docsDir: "content",
        docsRouteBasePath: "/",
        indexBlog: false,
        indexPages: false,
        ignoreFiles: [/^privacy-policy$/, /^terms$/],
        highlightSearchTermsOnTargetPage: true,
        searchBarShortcutHint: false,
      },
    ],
  ],

  plugins: [
    (context) =>
      sitePlugin(context, {
        pages,
        faq: faqOptions,
        enclaveNetwork: target === "production" ? "mainnet" : "testnet",
      }),
  ],

  clientModules: ["./src/docsHostRoot.ts"],

  themeConfig: {
    colorMode: { defaultMode: "dark", disableSwitch: true, respectPrefersColorScheme: false },
    navbar: {
      title: "zk.money",
      // The brand opens the docs: `/` is the download page, and on a docs host the CDN serves the
      // docs index there instead.
      logo: { alt: "zk.money", src: "favicon.png", href: "/docs" },
      items: [
        {
          to: "/docs",
          label: "Docs",
          position: "left",
          activeBaseRegex: "^/(docs|privacy-policy|terms)",
        },
        { href: downloadHref, label: "Download", position: "right" },
        { type: "search", position: "right" },
      ],
    },
    docs: { sidebar: { hideable: false } },
    tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
    // Monochrome code on a faint panel, as the pages always had: no syntax colors.
    prism: {
      theme: {
        plain: { color: "#bfc2d7", backgroundColor: "rgba(255, 255, 255, 0.06)" },
        styles: [],
      },
      darkTheme: {
        plain: { color: "#bfc2d7", backgroundColor: "rgba(255, 255, 255, 0.06)" },
        styles: [],
      },
    },
  } satisfies Preset.ThemeConfig,
}

export default config
