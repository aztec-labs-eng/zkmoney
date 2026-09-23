import { mkdirSync, writeFileSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Plugin } from "vite"
import type { PrerenderRoute } from "./prerenderEntry"

/**
 * Where each half of the site is served. One deploy answers both hosts, and `/` is a different
 * page on each — the download page on the download host, the docs index on the docs host — so a
 * single origin would declare those two equivalent. Each canonical names its own host, and each
 * host has its own build variable.
 */
export type SiteOrigins = { download: string; docs: string }

export function siteOrigins(env: Record<string, string | undefined>): SiteOrigins {
  return {
    download: env.VITE_DOWNLOAD_ORIGIN ?? "https://download.zk.money",
    docs: env.VITE_SITE_ORIGIN ?? "https://docs.zk.money",
  }
}

export const HOME_TITLE = "Download zk.money Desktop"
export const HOME_DESCRIPTION =
  "Run the zk.money wallet on your own computer. Same passkey, same accounts — reachable even if " +
  "the zk.money website is unavailable."
export const NOT_FOUND_TITLE = "Page not found — zk.money"

/** What the prerender entry renders: every doc route, the download page, the not-found body. */
export type SitePages = { routes: PrerenderRoute[]; home: string; notFound: string }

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
  let html = template.replace(
    /<title>[\s\S]*?<\/title>/,
    `<title>${escapeHtml(opts.title)}</title>`,
  )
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

/**
 * Every file the prerender emits, keyed by its path under the output directory: one HTML file per
 * route, the download page at the root, not-found.html, and robots.txt, sitemap.xml and llms.txt
 * from the same table. The table stays the only list, so the output cannot drift from the routes
 * the app resolves.
 *
 * The download page is the download origin's root; every route is a docs-origin URL. An empty
 * route table throws: `vercel.json` hands unknown paths to not-found.html, which is only safe while
 * the real routes exist as files.
 */
export function renderSite(
  template: string,
  pages: SitePages,
  origins: SiteOrigins,
): Map<string, string> {
  if (pages.routes.length === 0) {
    throw new Error("docs-prerender: the route table produced no pages; refusing to emit")
  }
  const files = new Map<string, string>()

  // The download page keeps its authored description; docs derive theirs.
  files.set(
    "index.html",
    renderShell(template, {
      title: HOME_TITLE,
      description: HOME_DESCRIPTION,
      canonical: `${origins.download}/`,
      body: pages.home,
    }),
  )

  for (const route of pages.routes) {
    files.set(
      `${route.path.replace(/^\//, "")}/index.html`,
      renderShell(template, {
        title: route.page.title,
        description: route.description,
        canonical: `${origins.docs}${route.path}`,
        body: route.html,
      }),
    )
  }

  // Served for every path the filesystem does not answer.
  files.set(
    "not-found.html",
    renderShell(template, {
      title: NOT_FOUND_TITLE,
      description: "This page does not exist.",
      body: pages.notFound,
      noindex: true,
    }),
  )

  files.set(
    "robots.txt",
    ["User-agent: *", "Allow: /", "", `Sitemap: ${origins.docs}/sitemap.xml`, ""].join("\n"),
  )

  const urls = [
    `  <url><loc>${origins.download}/</loc></url>`,
    ...pages.routes.map((r) => `  <url><loc>${origins.docs}${r.path}</loc></url>`),
  ].join("\n")
  files.set(
    "sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
  )

  // llms.txt: the index. llms-full.txt: the same docs in full, which is what the markdown
  // already is, so no second copy of the prose exists anywhere.
  const groups = new Map<string, string[]>()
  for (const r of pages.routes) {
    const line = `- [${r.page.nav.label}](${origins.docs}${r.path})${
      r.description ? `: ${r.description}` : ""
    }`
    groups.set(r.page.nav.group, [...(groups.get(r.page.nav.group) ?? []), line])
  }
  files.set(
    "llms.txt",
    [
      "# zk.money",
      "",
      `> ${HOME_DESCRIPTION}`,
      "",
      ...[...groups].flatMap(([group, lines]) => [`## ${group}`, "", ...lines, ""]),
      "## Full text",
      "",
      `- [All documentation in one file](${origins.docs}/llms-full.txt)`,
      "",
    ].join("\n"),
  )
  files.set(
    "llms-full.txt",
    pages.routes
      .map((r) => `<!-- ${origins.docs}${r.path} -->\n\n${r.page.markdown.trim()}\n`)
      .join("\n---\n\n"),
  )

  return files
}

/**
 * Writes `renderSite` into the built output after the client build. The entry is loaded through
 * Vite's SSR loader so `?raw` imports resolve exactly as they do in the browser build.
 */
export function prerender(): Plugin {
  let outDir = "dist"
  return {
    name: "docs-prerender",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      outDir = config.build.outDir
    },
    async closeBundle() {
      const { createServer } = await import("vite")
      const server = await createServer({
        configFile: false,
        logLevel: "error",
        server: { middlewareMode: true },
        appType: "custom",
      })
      try {
        const mod = await server.ssrLoadModule("/src/prerenderEntry.tsx")
        const pages: SitePages = {
          routes: mod.prerenderRoutes(),
          home: mod.prerenderHome(),
          notFound: mod.prerenderNotFound(),
        }
        const template = readFileSync(join(outDir, "index.html"), "utf8")
        const files = renderSite(template, pages, siteOrigins(process.env))
        for (const [file, contents] of files) {
          const target = join(outDir, file)
          mkdirSync(dirname(target), { recursive: true })
          writeFileSync(target, contents)
        }
        this.warn?.(
          `docs-prerender: ${pages.routes.length + 1} pages, sitemap, robots.txt, llms.txt`,
        )
      } finally {
        await server.close()
      }
    },
  }
}
