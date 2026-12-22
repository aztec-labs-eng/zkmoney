import type { Plugin } from "vite"

export interface PreviewCopy {
  title: string
  description: string
}

export const HOME_PREVIEW: PreviewCopy = {
  title: "zk.money",
  description:
    "Join zk.money to send or receive crypto privately. Open source, self-custodial, built on Ethereum.",
}

const LINK_PREVIEW: PreviewCopy = {
  title: "zk.money pay link",
  description: "Receive or send crypto privately with pay links.",
}

const PAY_PREVIEW: PreviewCopy = {
  title: "zk.money pay page",
  description: "Pay privately with zk.money, or from any Ethereum wallet.",
}

export const PAY_PAGE_PATH = /^\/pay\/[A-Za-z0-9_-]+$/

export const ROUTE_PAGES: Record<string, PreviewCopy> = {
  "link.html": LINK_PREVIEW,
  "request.html": LINK_PREVIEW,
  "split.html": LINK_PREVIEW,
  "pay.html": PAY_PREVIEW,
}

const PLACEHOLDER = /__OG_[A-Z_]+__/

function withCopy(html: string, copy: PreviewCopy): string {
  return html
    .replaceAll("__OG_TITLE__", copy.title)
    .replaceAll("__OG_DESCRIPTION__", copy.description)
}

function copyFor(url: string | undefined): PreviewCopy {
  const path = (url ?? "/").split(/[?#]/)[0]
  if (PAY_PAGE_PATH.test(path)) return PAY_PREVIEW
  return path === "/link" || path === "/request" || path === "/split" ? LINK_PREVIEW : HOME_PREVIEW
}

export function socialPreview(env: Record<string, string>): Plugin {
  const origin = (env.VITE_SITE_ORIGIN ?? "").replace(/\/$/, "")
  const desktop = env.VITE_DESKTOP_BUILD === "true"
  return {
    name: "social-preview",
    enforce: "post",
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        const withImage = html.replaceAll("__OG_IMAGE_URL__", `${origin}/og.png`)
        return ctx.server ? withCopy(withImage, copyFor(ctx.originalUrl)) : withImage
      },
    },
    generateBundle(_options, bundle) {
      const index = bundle["index.html"]
      if (index?.type !== "asset") return this.error("social-preview: no index.html in the bundle")
      const html = String(index.source)
      const page = (copy: PreviewCopy) => {
        const source = withCopy(html, copy)
        const left = PLACEHOLDER.exec(source)
        if (left) this.error(`social-preview: a page still carries ${left[0]}`)
        return source
      }
      index.source = page(HOME_PREVIEW)
      if (desktop) return
      for (const [fileName, copy] of Object.entries(ROUTE_PAGES)) {
        this.emitFile({ type: "asset", fileName, source: page(copy) })
      }
    },
  }
}
