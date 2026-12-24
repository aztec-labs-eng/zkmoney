import { relative } from "node:path"
import { fileURLToPath } from "node:url"
import type * as Preset from "@docusaurus/preset-classic"
import type { Config } from "@docusaurus/types"
import { buildTarget } from "./src/buildTarget"
import { assertNoReviewComments, writeFaqDoc, writeMarkdownCopies } from "./src/content"
import { docPages, sectionNext } from "./src/docs"
import { showDrafts } from "./src/env"
import { describe } from "./src/llms"
import sitePlugin from "./src/sitePlugin"
import { SITE_ORIGIN } from "./src/site"

const CONTENT_DIR = fileURLToPath(new URL("./content", import.meta.url))
/** Generated: every page's markdown, served at its route plus `.md`. */
const MARKDOWN_DIR = fileURLToPath(new URL("./generated-markdown", import.meta.url))

const target = buildTarget(process.env)
if (target === "production") assertNoReviewComments(CONTENT_DIR)

const faqOptions = { showDrafts: showDrafts(process.env) }
const pages = docPages({ faq: writeFaqDoc(CONTENT_DIR, faqOptions) })
writeMarkdownCopies(CONTENT_DIR, MARKDOWN_DIR, pages)
const nextAfterSectionStart = sectionNext(pages)
const pageByFile = new Map(pages.map((page) => [`${page.id}.md`, page]))

const config: Config = {
  title: "zk.money",
  favicon: "favicon.png",
  url: SITE_ORIGIN,
  baseUrl: "/",
  staticDirectories: ["static", MARKDOWN_DIR],
  titleDelimiter: "—",
  onBrokenLinks: "throw",
  onBrokenAnchors: "throw",
  onDuplicateRoutes: "throw",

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
          ...(nextAfterSectionStart.has(page.id)
            ? { pagination_next: nextAfterSectionStart.get(page.id) }
            : {}),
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
        // `/` only redirects (src/pages/index.tsx).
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

  plugins: [
    (context) => sitePlugin(context, { pages, faq: faqOptions, markdownDir: MARKDOWN_DIR }),
  ],

  clientModules: ["./src/docsHostRoot.ts", "./src/metricsClient.ts"],

  themeConfig: {
    colorMode: { defaultMode: "light", disableSwitch: false, respectPrefersColorScheme: false },
    navbar: {
      title: "zk.money",
      // The brand opens the docs index, which is the home page.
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
    // Monochrome code on the theme's card surface: no syntax colors.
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
