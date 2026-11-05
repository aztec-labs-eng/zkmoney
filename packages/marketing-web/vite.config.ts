import { defineConfig, type Plugin } from "vite"
import { faqPage, sitemap } from "./src/structuredData"

// FAQPage JSON-LD comes from the FAQ markup, and the sitemap's lastmod is the build date.
const seo = (): Plugin => ({
  name: "zk-money-seo",
  transformIndexHtml: (html) =>
    html.replace(
      "</head>",
      `  <script type="application/ld+json">${JSON.stringify(faqPage(html))}</script>\n  </head>`,
    ),
  generateBundle() {
    const lastmod = new Date().toISOString().slice(0, 10)
    this.emitFile({ type: "asset", fileName: "sitemap.xml", source: sitemap(lastmod) })
  },
})

export default defineConfig({ plugins: [seo()] })
