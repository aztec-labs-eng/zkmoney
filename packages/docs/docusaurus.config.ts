import { relative } from "node:path"
import { fileURLToPath } from "node:url"
import type * as Preset from "@docusaurus/preset-classic"
import type { Config } from "@docusaurus/types"
import { buildTarget } from "./src/buildTarget"
import { assertNoReviewComments, writeFaqDoc } from "./src/content"
import { docPages } from "./src/docs"
import { showDrafts } from "./src/env"
import { describe } from "./src/llms"
import sitePlugin from "./src/sitePlugin"
import { SITE_ORIGIN } from "./src/site"

const CONTENT_DIR = fileURLToPath(new URL("./content", import.meta.url))

const target = buildTarget(process.env)
if (target === "production") assertNoReviewComments(CONTENT_DIR)

const faqOptions = { showDrafts: showDrafts(process.env) }
const pages = docPages({ faq: writeFaqDoc(CONTENT_DIR, faqOptions) })
const pageByFile = new Map(pages.map((page) => [`${page.id}.md`, page]))

const config: Config = {
  title: "zk.money",
  favicon: "favicon.png",
  url: SITE_ORIGIN,
  baseUrl: "/",
  titleDelimiter: "—",
  onBrokenLinks: "throw",
  onBrokenAnchors: "throw",
  onDuplicateRoutes: "throw",

  markdown: {
    format: "detect",
    hooks: { onBrokenMarkdownLinks: "throw" },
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
            "../design-system/fonts/fonts.css",
            "../design-system/src/styles/styles.css",
            "./src/css/custom.css",
          ],
        },
        sitemap: { ignorePatterns: ["/search", "/"] },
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

  plugins: [(context) => sitePlugin(context, { pages, faq: faqOptions })],

  clientModules: ["./src/docsHostRoot.ts", "./src/metricsClient.ts"],

  themeConfig: {
    colorMode: { defaultMode: "light", disableSwitch: false, respectPrefersColorScheme: false },
    navbar: {
      title: "zk.money",
      logo: { alt: "zk.money", src: "favicon.png", href: "/docs" },
      items: [
        {
          to: "/docs",
          label: "Docs",
          position: "left",
          activeBaseRegex: "^/(docs|privacy-policy|terms)",
        },
        { type: "search", position: "right" },
      ],
    },
    docs: { sidebar: { hideable: false } },
    tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
    prism: {
      theme: {
        plain: { color: "var(--text-primary)", backgroundColor: "var(--surface-card)" },
        styles: [],
      },
      darkTheme: {
        plain: { color: "var(--text-primary)", backgroundColor: "var(--surface-card)" },
        styles: [],
      },
    },
  } satisfies Preset.ThemeConfig,
}

export default config
