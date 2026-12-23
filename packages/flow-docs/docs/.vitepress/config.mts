import { defineConfig } from "vitepress"
import { sidebar } from "./generated.json"

const base = process.env.DOCS_BASE ?? "/"

export default defineConfig({
  title: "zk.money flows",
  description: "How the main zk.money flows work, end to end, and the tests that cover them.",
  base,
  head: [["link", { rel: "icon", type: "image/svg+xml", href: `${base}favicon.svg` }]],
  themeConfig: {
    logo: { light: "/logo.svg", dark: "/logo-dark.svg" },
    sidebar,
    search: { provider: "local" },
    // The diagrams need the width that the outline would take.
    aside: false,
  },
})
