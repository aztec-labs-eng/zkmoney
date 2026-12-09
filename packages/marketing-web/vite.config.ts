import { join } from "node:path"
import { defaultClientConditions, defineConfig, type Plugin } from "vite"
import { fillCopy } from "./src/fillCopy"
import { faqPage, sitemap } from "./src/structuredData"

// FAQPage JSON-LD comes from the FAQ markup, and the sitemap's lastmod is the build date.
const seo = (): Plugin => ({
  name: "zk-money-seo",
  transformIndexHtml: (html, { path }) =>
    path !== "/index.html"
      ? html
      : html.replace(
          "</head>",
          `  <script type="application/ld+json">${JSON.stringify(
            faqPage(html),
          )}</script>\n  </head>`,
        ),
  generateBundle() {
    const lastmod = new Date().toISOString().slice(0, 10)
    this.emitFile({ type: "asset", fileName: "sitemap.xml", source: sitemap(lastmod) })
  },
})

const copy = (): Plugin => ({
  name: "zk-money-copy",
  transformIndexHtml: { order: "pre", handler: fillCopy },
})

// S3 preview folders (/previews/marketing-pr-<n>/) serve no directory index, so internal site
// paths rewrite to <base>...index.html when built with a non-root --base.
export function rewriteBaseLinks(html: string, base: string): string {
  if (base === "/") return html
  return html.replace(
    /href="\/((?:card\/(?:terms\/|privacy\/)?)?)"/g,
    (_, subpath: string) => `href="${base}${subpath}index.html"`,
  )
}

const baseLinks = (): Plugin => {
  let base = "/"
  return {
    name: "zk-money-base-links",
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: (html) => rewriteBaseLinks(html, base),
  }
}

export default defineConfig({
  plugins: [copy(), baseLinks(), seo()],
  // The donation card X frames (/xcard/donate/) is its own page beside the site.
  build: {
    rollupOptions: {
      input: {
        main: join(__dirname, "index.html"),
        xcard: join(__dirname, "xcard/donate/index.html"),
        card: join(__dirname, "card/index.html"),
        cardTerms: join(__dirname, "card/terms/index.html"),
        cardPrivacy: join(__dirname, "card/privacy/index.html"),
      },
    },
  },
  // The card reads workspace packages from source, so it needs no workspace build.
  resolve: { conditions: ["source", ...defaultClientConditions] },
  ssr: { resolve: { conditions: ["source"], externalConditions: ["source"] } },
})
