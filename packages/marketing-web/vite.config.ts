import { join } from "node:path"
import { defaultClientConditions, defineConfig, type Plugin } from "vite"
import { fillCopy } from "./src/fillCopy"
import { fillNotFound } from "./src/notFound/fillNotFound"
import { faqPage, sitemap } from "./src/structuredData"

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
  transformIndexHtml: { order: "pre", handler: (html) => fillNotFound(fillCopy(html)) },
})

export default defineConfig({
  plugins: [copy(), seo()],
  build: {
    rollupOptions: {
      input: {
        main: join(__dirname, "index.html"),
        xcard: join(__dirname, "xcard/donate/index.html"),
        pastUsers: join(__dirname, "welcome-back/index.html"),
        waitlist: join(__dirname, "waitlist/index.html"),
        notFound: join(__dirname, "not-found.html"),
      },
    },
  },
  resolve: { conditions: ["source", ...defaultClientConditions] },
  ssr: { resolve: { conditions: ["source"], externalConditions: ["source"] } },
})
