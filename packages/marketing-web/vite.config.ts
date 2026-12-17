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

export default defineConfig({
  plugins: [copy(), seo()],
  // The donation card X frames (/xcard/donate/), the past-user offer (/welcome-back/) and the
  // waitlist pages (/waitlist/, /mobile-app/, /card/, /beta/) are their own pages beside the site.
  build: {
    rollupOptions: {
      input: {
        main: join(__dirname, "index.html"),
        xcard: join(__dirname, "xcard/donate/index.html"),
        pastUsers: join(__dirname, "welcome-back/index.html"),
        waitlist: join(__dirname, "waitlist/index.html"),
        mobileApp: join(__dirname, "mobile-app/index.html"),
        card: join(__dirname, "card/index.html"),
        beta: join(__dirname, "beta/index.html"),
      },
    },
  },
  // The card reads workspace packages from source, so it needs no workspace build.
  resolve: { conditions: ["source", ...defaultClientConditions] },
  ssr: { resolve: { conditions: ["source"], externalConditions: ["source"] } },
})
