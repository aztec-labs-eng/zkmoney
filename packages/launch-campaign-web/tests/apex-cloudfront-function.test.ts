// The apex landing's edge (iac/launch-campaign/function/apex-viewer-request.js.tftpl), run as
// CloudFront runs it, with the prod hosts apex.tf passes filled in. Its card must match
// index.html's and the image it names.
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import { describe, expect, it } from "vitest"

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)))
const template = read(
  "../../../iac/launch-campaign/function/apex-viewer-request.js.tftpl",
).toString()
const indexHtml = read("../index.html").toString()
const ogPng = read("../public/og.png")

const CANONICAL_HOST = "zk.money"
const SITE_HOST = "launch.zk.money"
const SITE_ROOT = `https://${SITE_HOST}/`

interface CfValue {
  value: string
}
interface CfResponse {
  statusCode: number
  headers: Record<string, CfValue>
  body?: string
}
type Handler = (event: {
  request: {
    method: string
    uri: string
    querystring: Record<string, CfValue>
    headers: Record<string, CfValue>
  }
}) => CfResponse

const handler = vm.runInContext(
  `${template
    .replace("${canonical_host}", CANONICAL_HOST)
    .replace("${site_host}", SITE_HOST)}\nhandler`,
  vm.createContext({}),
) as Handler

function request(
  uri: string,
  { host = CANONICAL_HOST, method = "GET", query = {} as Record<string, string> } = {},
) {
  const querystring = Object.fromEntries(Object.entries(query).map(([k, v]) => [k, { value: v }]))
  return handler({ request: { method, uri, querystring, headers: { host: { value: host } } } })
}

const decode = (text: string) =>
  text
    .replace(/&mdash;/g, "—")
    .replace(/&hellip;/g, "…")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")

/** `property`/`name` → content of every <meta> outside <noscript>. */
function metaTags(html: string): Map<string, string> {
  const tags = new Map<string, string>()
  for (const [tag] of html
    .replace(/<noscript>[\s\S]*?<\/noscript>/g, "")
    .matchAll(/<meta\s[^>]*>/g)) {
    const key = /(?:property|name)="([^"]+)"/.exec(tag)?.[1]
    const content = /content="([^"]*)"/.exec(tag)?.[1]
    if (key && content !== undefined) tags.set(key, decode(content))
  }
  return tags
}

const landing = () => request("/").body ?? ""

describe("template", () => {
  it("has only the two placeholders apex.tf fills and no template directives", () => {
    expect(template.match(/\$\{[^}]*\}/g)).toEqual(["${canonical_host}", "${site_host}"])
    expect(template).not.toContain("%{")
  })
})

describe("the card", () => {
  it("is served at the root to any client, with absolute URLs", () => {
    const response = request("/")
    expect(response.statusCode).toBe(200)
    expect(response.headers["content-type"].value).toBe("text/html; charset=utf-8")
    const meta = metaTags(landing())
    expect(Object.fromEntries(meta)).toEqual({
      "description":
        "Join zk.money to send or receive crypto privately. Open source, self-custodial, built on Ethereum.",
      "viewport": "width=device-width, initial-scale=1",
      "og:site_name": "zk.money",
      "og:type": "website",
      "og:title": "zk.money",
      "og:description":
        "Join zk.money to send or receive crypto privately. Open source, self-custodial, built on Ethereum.",
      "og:url": "https://zk.money/",
      "og:image": "https://launch.zk.money/og.png",
      "og:image:width": "1200",
      "og:image:height": "600",
      "og:image:type": "image/png",
      "og:image:alt": "zk.money, your money is your business",
      "twitter:card": "summary_large_image",
      "twitter:title": "zk.money",
      "twitter:description":
        "Join zk.money to send or receive crypto privately. Open source, self-custodial, built on Ethereum.",
      "twitter:image": "https://launch.zk.money/og.png",
      "twitter:image:alt": "zk.money, your money is your business",
    })
    expect(/<title>([^<]*)<\/title>/.exec(landing())?.[1]).toBe("zk.money")
  })

  it("precedes every redirect in the document", () => {
    const html = landing()
    const firstRedirect = Math.min(html.indexOf("<noscript>"), html.indexOf("<script>"))
    expect(firstRedirect).toBeGreaterThan(0)
    expect(html.slice(0, firstRedirect)).toContain('property="og:image"')
    expect(html.slice(firstRedirect)).not.toMatch(/og:|twitter:/)
  })

  it("matches the site's own card in index.html", () => {
    const site = metaTags(indexHtml.replace(/__SITE_ORIGIN__/g, `https://${SITE_HOST}`))
    const apex = metaTags(landing())
    for (const key of [
      "description",
      "og:site_name",
      "og:title",
      "og:description",
      "og:type",
      "og:image",
      "og:image:width",
      "og:image:height",
      "og:image:type",
      "og:image:alt",
      "twitter:card",
      "twitter:image",
    ]) {
      expect(apex.get(key), key).toBe(site.get(key))
    }
    expect(/<title>([^<]*)<\/title>/.exec(indexHtml)?.[1]).toBe("zk.money")
  })

  it("names the real size of public/og.png", () => {
    // PNG IHDR: width and height are the big-endian words at bytes 16 and 20.
    expect(ogPng.subarray(1, 4).toString()).toBe("PNG")
    const meta = metaTags(landing())
    expect(String(ogPng.readUInt32BE(16))).toBe(meta.get("og:image:width"))
    expect(String(ogPng.readUInt32BE(20))).toBe(meta.get("og:image:height"))
  })

  it("is one fixed document whatever the host or query", () => {
    const hostile = { next: '"><script>alert(1)</script>', utm_source: "x-post" }
    for (const host of ["www.zk.money", "d111111abcdef8.cloudfront.net"]) {
      expect(request("/", { host }).body).toBe(landing())
    }
    expect(request("/", { query: hostile }).body).toBe(landing())
  })

  it("answers HEAD with the headers and no body", () => {
    const response = request("/", { method: "HEAD" })
    expect(response.statusCode).toBe(200)
    expect(response.headers["content-type"].value).toBe("text/html; charset=utf-8")
    expect(response.body).toBe("")
  })
})

describe("the redirect", () => {
  /** Where the page's script sends a browser whose URL carries `search`. */
  function scriptTarget(search: string): string {
    const script = /<script>([\s\S]*?)<\/script>/.exec(landing())?.[1] ?? ""
    let target = ""
    vm.runInContext(
      script,
      vm.createContext({ location: { search, replace: (url: string) => (target = url) } }),
    )
    return target
  }

  it("sends browsers to the site root, keeping only the query string", () => {
    expect(scriptTarget("")).toBe(SITE_ROOT)
    expect(scriptTarget("?utm_source=x-post&invite=k7mv2xq")).toBe(
      `${SITE_ROOT}?utm_source=x-post&invite=k7mv2xq`,
    )
    expect(new URL(scriptTarget("?next=//evil.example/@x")).origin).toBe(`https://${SITE_HOST}`)
  })

  it("refreshes only without scripting, leaving the script as the one redirect", () => {
    const html = landing()
    expect(html.match(/http-equiv="refresh"/g)).toHaveLength(1)
    expect(/<noscript>([\s\S]*?)<\/noscript>/.exec(html)?.[1]).toBe(
      `<meta http-equiv="refresh" content="0;url=${SITE_ROOT}">`,
    )
    expect(html).toContain(`<a href="${SITE_ROOT}">`)
  })
})

describe("other paths", () => {
  it("serves robots.txt allowing every crawler", () => {
    const response = request("/robots.txt")
    expect(response.statusCode).toBe(200)
    expect(response.headers["content-type"].value).toBe("text/plain; charset=utf-8")
    expect(response.body).toBe("User-agent: *\nAllow: /\n")
  })

  it("redirects everything else to the one document, dropping the path and query", () => {
    for (const uri of [
      "/foo",
      "/index.html",
      "/og.png",
      "/.well-known/webauthn",
      "/robots.txt/x",
    ]) {
      const response = request(uri, { host: "www.zk.money", query: { utm_source: "x-post" } })
      expect(response.statusCode, uri).toBe(302)
      expect(response.headers.location.value, uri).toBe("https://zk.money/")
      expect(response.body, uri).toBeUndefined()
    }
  })
})
