// The campaign's remaining edges (iac/launch-campaign/function/viewer-request.js.tftpl), driven the
// way CloudFront drives them: the old hosts' redirects to the wallet's /launch, and the invite
// host's curtain, stamp and rewrite, kept in step with lib/basicAuth.ts and lib/originTrust.ts.
// The template's Terraform placeholders are filled here.
import crypto from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import { describe, expect, it } from "vitest"
import { BASIC_AUTH_CHALLENGE, BASIC_AUTH_COOKIE } from "../lib/basicAuth"
import { INVITE_CODE_ALPHABET, INVITE_CODE_LENGTH, INVITE_TAG_RE } from "../lib/invite/constants"
import { EDGE_VIEWER_IP_HEADER, ORIGIN_VERIFY_HEADER } from "../lib/originTrust"
import { CAMPAIGN_BASE_PATH } from "../lib/sitePath"

const template = readFileSync(
  fileURLToPath(
    new URL("../../../iac/launch-campaign/function/viewer-request.js.tftpl", import.meta.url),
  ),
  "utf8",
)

const responseSource = readFileSync(
  fileURLToPath(
    new URL("../../../iac/launch-campaign/function/viewer-response.js", import.meta.url),
  ),
  "utf8",
)

const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
const BASIC = `Basic ${Buffer.from("user:pass").toString("base64")}`
const VIEWER_IP = "203.0.113.5"
const WALLET_HOST = "wallet.staging.example"
const SITE_URL = `https://${WALLET_HOST}/launch`
const OLD_HOST = "launch.staging.example"
const INVITE_HOST = "invite.staging.example"
const PREVIEW_HOST_SUFFIX = "launch.staging.example"
const PREVIEW_WALLET_ZONE = "staging.example"

interface CfValue {
  value: string
}
interface CfRequest {
  method: string
  uri: string
  querystring: Record<string, CfValue & { multiValue?: readonly CfValue[] }>
  headers: Record<string, CfValue>
  cookies: Record<string, CfValue>
}
interface CfResponse {
  statusCode: number
  statusDescription?: string
  headers?: Record<string, CfValue>
}
type CfEvent = { viewer: { ip: string }; request: CfRequest }
type Handler = (event: CfEvent) => Promise<CfRequest | CfResponse>

const isResponse = (result: CfRequest | CfResponse): result is CfResponse => "statusCode" in result

type Render = {
  mode?: "redirect" | "invite"
  basicAuthRequired?: boolean
  siteUrl?: string
  previewHostSuffix?: string
  previewWalletZone?: string
}

/** Runs the template as CloudFront would, with the `cloudfront` module replaced by a KeyValueStore
 * stub (a missing key throws, like the real one). */
function loadHandler(
  keys: Record<string, string>,
  {
    mode = "redirect",
    basicAuthRequired = true,
    siteUrl = SITE_URL,
    previewHostSuffix = "",
    previewWalletZone = "",
  }: Render = {},
): Handler {
  const code = template
    .replace('import cf from "cloudfront"', "")
    .replace('import crypto from "crypto"', "")
    .replace("${mode}", mode)
    .replace("${basic_auth_required}", String(basicAuthRequired))
    .replace("${site_url}", siteUrl)
    .replace("${site_host}", siteUrl ? WALLET_HOST : "")
    .replace("${invite_host}", mode === "invite" ? INVITE_HOST : "")
    .replace("${preview_host_suffix}", previewHostSuffix)
    .replace("${preview_wallet_zone}", previewWalletZone)
  const cf = {
    kvs: () => ({
      get: async (key: string) => {
        if (!(key in keys)) throw new Error(`KeyNotFound: ${key}`)
        return keys[key]
      },
    }),
  }
  return vm.runInContext(`${code}\nhandler`, vm.createContext({ cf, crypto })) as Handler
}

interface CfCookie extends CfValue {
  attributes?: string
}
type ResponseEvent = {
  request: CfRequest
  response: {
    statusCode: number
    headers: Record<string, CfValue>
    cookies: Record<string, CfCookie>
  }
}

/** The cookies viewer-response.js sets on a `statusCode` answer to `event`. */
function issuedCookies(event: CfEvent, statusCode = 200): Record<string, CfCookie> {
  const handler = vm.runInContext(
    `${responseSource.replace('import crypto from "crypto"', "")}\nhandler`,
    vm.createContext({ crypto }),
  ) as (event: ResponseEvent) => ResponseEvent["response"]
  return handler({ request: event.request, response: { statusCode, headers: {}, cookies: {} } })
    .cookies
}

/** `event` as the browser resends it once it holds `cookies` and has forgotten the credentials. */
function withCookies(event: CfEvent, cookies: Record<string, CfCookie>): CfEvent {
  const headers = { ...event.request.headers }
  delete headers.authorization
  const held = Object.fromEntries(Object.entries(cookies).map(([k, v]) => [k, { value: v.value }]))
  return { ...event, request: { ...event.request, headers, cookies: held } }
}

function viewerRequest(
  uri: string,
  headers: Record<string, string> = {},
  host = OLD_HOST,
  querystring: CfRequest["querystring"] = {},
): CfEvent {
  const cfHeaders: Record<string, CfValue> = { host: { value: host } }
  for (const [name, value] of Object.entries(headers)) cfHeaders[name] = { value }
  return {
    viewer: { ip: VIEWER_IP },
    request: { method: "GET", uri, querystring, headers: cfHeaders, cookies: {} },
  }
}

const ALL_KEYS = { "basic-auth": BASIC, "origin-secret": SECRET }

const location = (result: CfRequest | CfResponse) =>
  isResponse(result) ? result.headers?.location?.value : undefined

describe("template drift", () => {
  it("uses the shared invite code and tag shapes, header names, cookie and path", () => {
    expect(template).toContain(`[${INVITE_CODE_ALPHABET}]{${INVITE_CODE_LENGTH}}`)
    expect(template).toContain(`(?:@|%40)(${INVITE_TAG_RE.source.slice(1, -1)})`)
    expect(template).toContain(`"${ORIGIN_VERIFY_HEADER}"`)
    expect(template).toContain(`"${EDGE_VIEWER_IP_HEADER}"`)
    expect(template).toContain(BASIC_AUTH_CHALLENGE)
    expect(template).toContain(`"${BASIC_AUTH_COOKIE}"`)
    expect(template).toContain(`const CAMPAIGN_PATH = "${CAMPAIGN_BASE_PATH}"`)
  })
})

describe("the old campaign host", () => {
  const handler = loadHandler(ALL_KEYS)

  it("redirects every path to the same path under the campaign on the wallet host", async () => {
    for (const [uri, target] of [
      ["/", `${SITE_URL}/`],
      ["/queue", `${SITE_URL}/queue`],
      ["/index.html", `${SITE_URL}/index.html`],
      ["/og.png", `${SITE_URL}/og.png`],
      ["/assets/index-abc.js", `${SITE_URL}/assets/index-abc.js`],
      ["/api/auth/get-session", `${SITE_URL}/api/auth/get-session`],
      ["/invite/k7mv2xq", `${SITE_URL}/invite/k7mv2xq`],
      ["/invite/@alice", `${SITE_URL}/invite/@alice`],
    ]) {
      const result = await handler(viewerRequest(uri))
      expect(isResponse(result) && result.statusCode, uri).toBe(301)
      expect(location(result), uri).toBe(target)
    }
  })

  it("keeps the query string, invite and share links included", async () => {
    for (const [querystring, expected] of [
      [{ ref: { value: "k7mv2xq" } }, "?ref=k7mv2xq"],
      [{ invite: { value: "k7mv2xq" }, screen: { value: "queue" } }, "?invite=k7mv2xq&screen=queue"],
      [{ signedout: { value: "1" } }, "?signedout=1"],
      [{ q: { value: "a b&c" } }, "?q=a%20b%26c"],
      [{ flag: { value: "" } }, "?flag"],
      [{ a: { value: "1", multiValue: [{ value: "1" }, { value: "2" }] } }, "?a=1&a=2"],
    ] as const) {
      const result = await handler(viewerRequest("/", {}, OLD_HOST, querystring))
      expect(location(result)).toBe(`${SITE_URL}/${expected}`)
    }
  })

  it("redirects whatever the method, credentials or cookies, and reads no key", async () => {
    for (const method of ["GET", "HEAD", "POST", "OPTIONS"]) {
      for (const load of [handler, loadHandler({}), loadHandler({}, { basicAuthRequired: false })]) {
        const event = viewerRequest("/api/auth/sign-out", { authorization: BASIC })
        event.request.method = method
        const result = await load(event)
        expect(isResponse(result) && result.statusCode, method).toBe(301)
        expect(location(result), method).toBe(`${SITE_URL}/api/auth/sign-out`)
      }
    }
  })

  it("answers 404 on a tier with no wallet to redirect to", async () => {
    const dev = loadHandler(ALL_KEYS, { siteUrl: "" })
    const result = await dev(viewerRequest("/"))
    expect(isResponse(result) && result.statusCode).toBe(404)
  })
})

describe("the old preview hosts", () => {
  const handler = loadHandler(ALL_KEYS, {
    siteUrl: "",
    previewHostSuffix: PREVIEW_HOST_SUFFIX,
    previewWalletZone: PREVIEW_WALLET_ZONE,
  })

  it("redirect to the paired wallet preview's campaign", async () => {
    for (const [uri, querystring, expected] of [
      ["/", {}, ""],
      ["/queue", {}, "/queue"],
      ["/assets/index-abc.js", {}, "/assets/index-abc.js"],
      ["/", { ref: { value: "k7mv2xq" } }, "/?ref=k7mv2xq"],
    ] as const) {
      const result = await handler(
        viewerRequest(uri, {}, `pr-1482.${PREVIEW_HOST_SUFFIX}`, querystring),
      )
      expect(isResponse(result) && result.statusCode, uri).toBe(301)
      expect(location(result), uri).toBe(
        `https://wallet-pr-1482.${PREVIEW_WALLET_ZONE}/launch${expected || uri}`,
      )
    }
  })

  it("answer 404 to hosts outside the exact PR pattern", async () => {
    for (const host of [
      PREVIEW_HOST_SUFFIX,
      `pr-nope.${PREVIEW_HOST_SUFFIX}`,
      `pr-1482.evil-${PREVIEW_HOST_SUFFIX}`,
      `wallet-pr-1482.${PREVIEW_HOST_SUFFIX}`,
      "d111111abcdef8.cloudfront.net",
    ]) {
      const result = await handler(viewerRequest("/", {}, host))
      expect(isResponse(result) && result.statusCode, host).toBe(404)
    }
  })
})

describe("invite host", () => {
  const inviteRequest = (uri: string, headers: Record<string, string> = {}) =>
    viewerRequest(uri, headers, INVITE_HOST)
  const load = (keys: Record<string, string>, render: Render = {}) =>
    loadHandler(keys, { mode: "invite", ...render })

  it("rewrites <host>/<code> to the landing page, stamped for the campaign's host", async () => {
    const handler = load(ALL_KEYS)
    const result = (await handler(
      inviteRequest("/k7mv2xq", {
        "authorization": BASIC,
        "x-forwarded-host": "evil.example",
        "cookie": "ref=1",
      }),
    )) as CfRequest
    expect(isResponse(result)).toBe(false)
    expect(result.uri).toBe("/invite/k7mv2xq")
    expect(result.headers[ORIGIN_VERIFY_HEADER]?.value).toBe(SECRET)
    expect(result.headers[EDGE_VIEWER_IP_HEADER]?.value).toBe(VIEWER_IP)
    expect(result.headers["x-forwarded-host"]?.value).toBe(WALLET_HOST)
    expect(result.headers.cookie?.value).toBe("ref=1")
  })

  it("rewrites <host>/@<tag> to the tag landing, the prefix kept and the case untouched", async () => {
    const handler = load(ALL_KEYS)
    for (const [uri, landing] of [
      ["/@alice", "/invite/@alice"],
      ["/@HonkGoose", "/invite/@HonkGoose"],
      ["/%40alice", "/invite/@alice"],
      // A tag that spells a code still lands as a tag.
      ["/@chrs999", "/invite/@chrs999"],
    ]) {
      const result = (await handler(
        inviteRequest(uri, { "authorization": BASIC, "x-forwarded-host": "evil.example" }),
      )) as CfRequest
      expect(isResponse(result), uri).toBe(false)
      expect(result.uri, uri).toBe(landing)
      expect(result.headers[ORIGIN_VERIFY_HEADER]?.value).toBe(SECRET)
      expect(result.headers[EDGE_VIEWER_IP_HEADER]?.value).toBe(VIEWER_IP)
      expect(result.headers["x-forwarded-host"]?.value).toBe(WALLET_HOST)
    }
  })

  it("keeps the coded link coded, even when it spells a tag", async () => {
    const handler = load(ALL_KEYS)
    const result = (await handler(inviteRequest("/chrs999", { authorization: BASIC }))) as CfRequest
    expect(result.uri).toBe("/invite/chrs999")
  })

  it("fails closed until the basic-auth credential exists", async () => {
    const handler = load({ "origin-secret": SECRET })
    for (const uri of ["/k7mv2xq", "/@alice"]) {
      const result = await handler(inviteRequest(uri))
      expect(isResponse(result) && result.statusCode, uri).toBe(503)
    }
  })

  it("challenges invite links without matching credentials", async () => {
    const handler = load(ALL_KEYS)
    const anonymous = await handler(inviteRequest("/k7mv2xq"))
    expect(isResponse(anonymous) && anonymous.statusCode).toBe(401)
    expect(isResponse(anonymous) && anonymous.headers?.["www-authenticate"]?.value).toBe(
      BASIC_AUTH_CHALLENGE,
    )
    const wrong = await handler(
      inviteRequest("/k7mv2xq", { authorization: "Basic bm90OnRoaXM=" }),
    )
    expect(isResponse(wrong) && wrong.statusCode).toBe(401)
    const right = await handler(inviteRequest("/k7mv2xq", { authorization: BASIC }))
    expect(isResponse(right)).toBe(false)
    const tagged = await handler(inviteRequest("/@alice"))
    expect(isResponse(tagged) && tagged.statusCode).toBe(401)
  })

  it("remembers a header login with a cookie that then passes on its own", async () => {
    const login = inviteRequest("/k7mv2xq", { authorization: BASIC })
    const issued = issuedCookies(login)
    expect(Object.keys(issued)).toEqual([BASIC_AUTH_COOKIE])
    expect(issued[BASIC_AUTH_COOKIE].value).toMatch(/^[0-9a-f]{64}$/)
    expect(issued[BASIC_AUTH_COOKIE].attributes).toBe(
      "Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000",
    )
    const handler = load(ALL_KEYS)
    const result = await handler(withCookies(login, issued))
    expect(isResponse(result)).toBe(false)
    expect((result as CfRequest).uri).toBe("/invite/k7mv2xq")
    // Held already: nothing is issued twice.
    const again = inviteRequest("/k7mv2xq", { authorization: BASIC })
    again.request.cookies = withCookies(again, issued).request.cookies
    expect(issuedCookies(again)).toEqual({})
  })

  it("refuses a cookie minted from any other credential, including a replaced one", async () => {
    const handler = load(ALL_KEYS)
    const wrong = issuedCookies(inviteRequest("/k7mv2xq", { authorization: "Basic bm90OnRoaXM=" }))
    for (const cookies of [wrong, { [BASIC_AUTH_COOKIE]: { value: BASIC } }]) {
      const result = await handler(withCookies(inviteRequest("/k7mv2xq"), cookies))
      expect(isResponse(result) && result.statusCode).toBe(401)
    }
    const rotated = load({ ...ALL_KEYS, "basic-auth": "Basic bmV3Om5ldw==" })
    const stale = issuedCookies(inviteRequest("/k7mv2xq", { authorization: BASIC }))
    const result = await rotated(withCookies(inviteRequest("/k7mv2xq"), stale))
    expect(isResponse(result) && result.statusCode).toBe(401)
  })

  it("the cookie neither arms nor disarms the gate", async () => {
    const cookies = issuedCookies(inviteRequest("/k7mv2xq", { authorization: BASIC }))
    const required = await load({ "origin-secret": SECRET })(
      withCookies(inviteRequest("/k7mv2xq"), cookies),
    )
    expect(isResponse(required) && required.statusCode).toBe(503)
    const open = load({ "origin-secret": SECRET }, { basicAuthRequired: false })
    for (const event of [inviteRequest("/k7mv2xq"), withCookies(inviteRequest("/k7mv2xq"), cookies)]) {
      expect(isResponse(await open(event))).toBe(false)
    }
  })

  it("issues nothing without basic credentials or on an error response", () => {
    expect(issuedCookies(inviteRequest("/k7mv2xq"))).toEqual({})
    expect(issuedCookies(inviteRequest("/k7mv2xq", { authorization: "Bearer abc" }))).toEqual({})
    expect(issuedCookies(inviteRequest("/k7mv2xq", { authorization: BASIC }), 404)).toEqual({})
  })

  it("serves invite links without credentials once the gate is intentionally off", async () => {
    const handler = load({ "origin-secret": SECRET }, { basicAuthRequired: false })
    const result = await handler(inviteRequest("/k7mv2xq"))
    expect(isResponse(result)).toBe(false)
  })

  it("sends every other path to the campaign on the wallet host", async () => {
    const handler = load(ALL_KEYS)
    for (const uri of [
      "/",
      "/k7mv2x",
      "/aeiouae",
      "/k7mv2xq/",
      "/invite/k7mv2xq",
      "/api/auth/get-session",
      // A bare tag is not a link: only the @ form is.
      "/alice",
      "/@al",
      "/@-alice",
      "/@alice/",
      "/@alice/extra",
      "/@a_lice",
    ]) {
      const result = await handler(inviteRequest(uri))
      expect(isResponse(result) && result.statusCode, uri).toBe(302)
      expect(location(result), uri).toBe(`${SITE_URL}${uri}`)
    }
    const dev = load(ALL_KEYS, { siteUrl: "" })
    const result = await dev(inviteRequest("/"))
    expect(isResponse(result) && result.statusCode).toBe(404)
  })

  it("refuses any other host", async () => {
    const handler = load(ALL_KEYS)
    const result = await handler(viewerRequest("/k7mv2xq", { authorization: BASIC }, OLD_HOST))
    expect(isResponse(result) && result.statusCode).toBe(403)
  })

  it("fails closed without the origin secret", async () => {
    const handler = load({ "basic-auth": BASIC })
    const result = await handler(inviteRequest("/k7mv2xq", { authorization: BASIC }))
    expect(isResponse(result) && result.statusCode).toBe(503)
  })
})
