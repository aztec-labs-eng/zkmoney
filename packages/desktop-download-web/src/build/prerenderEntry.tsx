/**
 * Loaded only by the prerender step in vite.config.ts, through Vite's SSR module loader, so that
 * `?raw` markdown imports and the route table resolve exactly as they do in the client build. Never
 * imported by browser code, so `react-dom/server` stays out of the bundle.
 */
import { renderToStaticMarkup } from "react-dom/server"
import { App } from "../App"
import { DOC_PAGES, type DocPage } from "../docs/docs"

export type PrerenderRoute = { path: string; page: DocPage; description: string; html: string }

/**
 * A page's own opening paragraph, flattened to a meta description. Derived rather than authored so
 * it cannot drift from the page, and so adding a page needs no second piece of copy.
 */
export function describe(markdown: string): string {
  const body = markdown.replace(/^#.*$/m, "")
  const para = body
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .find((block) => block.length > 0 && !block.startsWith("#") && !block.startsWith("```"))
  if (!para) return ""
  const flat = para
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*`_]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (flat.length <= 155) return flat
  return flat.slice(0, 155).replace(/\s+\S*$/, "") + "…"
}

/** Every route the build serves, with its rendered markup. */
export function prerenderRoutes(): PrerenderRoute[] {
  return Object.entries(DOC_PAGES).map(([path, page]) => ({
    path,
    page,
    description: describe(page.markdown),
    html: renderToStaticMarkup(<App path={path} />),
  }))
}

/** The download page at `/`, which is not in DOC_PAGES. */
export function prerenderHome(): string {
  return renderToStaticMarkup(<App path="/" />)
}

/** The body served for any path that resolves to nothing. */
export function prerenderNotFound(): string {
  return renderToStaticMarkup(<App path="/__not_found__" />)
}
