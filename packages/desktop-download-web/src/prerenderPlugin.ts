import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Plugin } from "vite"

/**
 * Where each half of the site is served. One deploy answers both hosts, and `/` is a different
 * page on each — the download page on the download host, the docs index on the docs host — so a
 * single origin would declare those two equivalent. Each canonical names its own host.
 */
export const DOWNLOAD_ORIGIN = process.env.VITE_DOWNLOAD_ORIGIN ?? "https://download.zk.money"
export const SITE_ORIGIN = process.env.VITE_SITE_ORIGIN ?? "https://docs.zk.money"

const HOME_DESCRIPTION =
  "Run the zk.money wallet on your own computer. Same passkey, same accounts — reachable even if " +
  "the zk.money website is unavailable."

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

/**
 * Fills the built shell for one route: real title, real description, a canonical link, and the
 * rendered markup inside #root. React replaces #root on mount, so this is what non-JS clients read
 * and nothing more.
 */
export function renderShell(
  template: string,
  opts: { title: string; description: string; canonical?: string; body: string; noindex?: boolean },
): string {
  let html = template.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(opts.title)}</title>`)
  html = html.replace(
    /<meta\s+name="description"[\s\S]*?\/>/,
    `<meta name="description" content="${escapeHtml(opts.description)}" />`,
  )
  const head: string[] = []
  if (opts.canonical) head.push(`<link rel="canonical" href="${escapeHtml(opts.canonical)}" />`)
  if (opts.noindex) head.push(`<meta name="robots" content="noindex" />`)
  if (head.length > 0) html = html.replace("</head>", `  ${head.join("\n    ")}\n  </head>`)
  return html.replace('<div id="root"></div>', `<div id="root">${opts.body}</div>`)
}

function write(outDir: string, file: string, contents: string): void {
  const target = join(outDir, file)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, contents)
}

/**
 * Renders every route in the table to its own HTML file, and emits robots.txt, sitemap.xml and
 * llms.txt from that same table. The table stays the only list: nothing here is hand-maintained,
 * so the output cannot drift from the routes the app resolves.
 *
 * `vercel.json` rewrites only what the filesystem does not answer, so once these files exist the
 * rewrite catches unknown paths alone — which is why it can point at a noindex'd not-found page.
 * That coupling is why an empty render fails the build rather than shipping a site where every
 * route falls through to not-found.
 */
export function prerender(): Plugin {
  let outDir = "dist"
  // The build's compile-time constants, so the prerendered modules see the same values.
  let define: Record<string, unknown> = {}
  return {
    name: "docs-prerender",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      outDir = config.build.outDir
      define = config.define ?? {}
    },
    async closeBundle() {
      const { createServer } = await import("vite")
      const server = await createServer({
        configFile: false,
        logLevel: "error",
        server: { middlewareMode: true },
        appType: "custom",
        // Rendering runs through SSR alone; the client dep scan would also walk the donation card's
        // entry (xcard/donate/index.html), whose workspace imports resolve only in the build.
        optimizeDeps: { noDiscovery: true, entries: [] },
        define,
      })
      try {
        const mod = await server.ssrLoadModule("/src/prerenderEntry.tsx")
        const routes = mod.prerenderRoutes() as {
          path: string
          page: { title: string; markdown: string; nav: { group: string; label: string } }
          description: string
          html: string
        }[]

        if (routes.length === 0) {
          throw new Error("docs-prerender: the route table produced no pages; refusing to emit")
        }

        const template = readFileSync(join(outDir, "index.html"), "utf8")

        // The download page keeps its authored description; docs derive theirs.
        write(
          outDir,
          "index.html",
          renderShell(template, {
            title: "Download zk.money Desktop",
            description: HOME_DESCRIPTION,
            canonical: `${DOWNLOAD_ORIGIN}/`,
            body: mod.prerenderHome(),
          }),
        )

        for (const route of routes) {
          write(
            outDir,
            `${route.path.replace(/^\//, "")}/index.html`,
            renderShell(template, {
              title: route.page.title,
              description: route.description,
              canonical: `${SITE_ORIGIN}${route.path}`,
              body: route.html,
            }),
          )
        }

        // Served for every path the filesystem does not answer.
        write(
          outDir,
          "not-found.html",
          renderShell(template, {
            title: "Page not found — zk.money",
            description: "This page does not exist.",
            body: mod.prerenderNotFound(),
            noindex: true,
          }),
        )

        write(
          outDir,
          "robots.txt",
          ["User-agent: *", "Allow: /", "", `Sitemap: ${SITE_ORIGIN}/sitemap.xml`, ""].join("\n"),
        )

        // The download page is its own host's root; everything else is a docs page.
        const urls = [
          `  <url><loc>${DOWNLOAD_ORIGIN}/</loc></url>`,
          ...routes.map((r) => `  <url><loc>${SITE_ORIGIN}${r.path}</loc></url>`),
        ].join("\n")
        write(
          outDir,
          "sitemap.xml",
          `<?xml version="1.0" encoding="UTF-8"?>\n` +
            `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
        )

        // llms.txt: the index. llms-full.txt: the same docs in full, which is what the markdown
        // already is, so no second copy of the prose exists anywhere.
        const groups = new Map<string, string[]>()
        for (const r of routes) {
          const line = `- [${r.page.nav.label}](${SITE_ORIGIN}${r.path})${r.description ? `: ${r.description}` : ""}`
          groups.set(r.page.nav.group, [...(groups.get(r.page.nav.group) ?? []), line])
        }
        write(
          outDir,
          "llms.txt",
          [
            "# zk.money",
            "",
            `> ${HOME_DESCRIPTION}`,
            "",
            ...[...groups].flatMap(([group, lines]) => [`## ${group}`, "", ...lines, ""]),
            "## Full text",
            "",
            `- [All documentation in one file](${SITE_ORIGIN}/llms-full.txt)`,
            "",
          ].join("\n"),
        )
        write(
          outDir,
          "llms-full.txt",
          routes.map((r) => `<!-- ${SITE_ORIGIN}${r.path} -->\n\n${r.page.markdown.trim()}\n`).join("\n---\n\n"),
        )

        this.warn?.(`docs-prerender: ${routes.length + 1} pages, sitemap, robots.txt, llms.txt`)
      } finally {
        await server.close()
      }
    },
  }
}
