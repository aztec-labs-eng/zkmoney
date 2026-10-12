// The AWS host's edge (iac/launch-campaign/function/viewer-request.js.tftpl), driven the
// way CloudFront drives it, so its gate, stamp and rewrite stay in step with middleware.ts,
// lib/basicAuth.ts and lib/originTrust.ts. The template's Terraform placeholders are filled here.
import crypto from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import { describe, expect, it } from "vitest"
import { BASIC_AUTH_CHALLENGE, BASIC_AUTH_COOKIE, isPublicBasicAuthPath } from "../lib/basicAuth"
import { INVITE_CODE_ALPHABET, INVITE_CODE_LENGTH, INVITE_TAG_RE } from "../lib/invite/constants"
import { EDGE_VIEWER_IP_HEADER, ORIGIN_VERIFY_HEADER } from "../lib/originTrust"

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

const closedSource = readFileSync(
  fileURLToPath(
    new URL("../../../iac/launch-campaign/function/closed-redirect.js.tftpl", import.meta.url),
  ),
  "utf8",
)

const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
const BASIC = `Basic ${Buffer.from("user:pass").toString("base64")}`
const VIEWER_IP = "203.0.113.5"
const SITE_HOST = "launch-aws.example"
const INVITE_HOST = "invite-aws.example"
const PREVIEW_HOST_SUFFIX = "launch.staging.example"

interface CfValue {
  value: string
}
interface CfRequest {
  method: string
  uri: string
  querystring: Record<string, CfValue>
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

/** Runs the template as CloudFront would, with the `cloudfront` module replaced by a KeyValueStore
 * stub (a missing key throws, like the real one; `unreadable` makes every read throw). */
function loadHandler(
  keys: Record<string, string>,
  {
    basicAuthRequired = true,
    mode = "site",
    siteHost = "",
    previewHostSuffix = "",
    unreadable = false,
  } = {},
): Handler {
  const code = template
    .replace('import cf from "cloudfront"', "")
    .replace('import crypto from "crypto"', "")
    .replace("${mode}", mode)
    .replace("${basic_auth_required}", String(basicAuthRequired))
    .replace("${site_host}", siteHost)
    .replace("${invite_host}", mode === "invite" ? INVITE_HOST : "")
    .replace("${preview_host_suffix}", previewHostSuffix)
  const cf = {
    kvs: () => ({
      exists: async (key: string) => {
        if (unreadable) throw new Error("KVS unavailable")
        return key in keys
      },
      get: async (key: string) => {
        if (unreadable) throw new Error("KVS unavailable")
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

function viewerRequest(uri: string, headers: Record<string, string> = {}, ip = VIEWER_IP): CfEvent {
  const cfHeaders: Record<string, CfValue> = { host: { value: SITE_HOST } }
  for (const [name, value] of Object.entries(headers)) cfHeaders[name] = { value }
  return {
    viewer: { ip },
    request: { method: "GET", uri, querystring: {}, headers: cfHeaders, cookies: {} },
  }
}

const ALL_KEYS = { "basic-auth": BASIC, "origin-secret": SECRET }

describe("template drift", () => {
  it("uses the shared invite code and tag shapes and header names", () => {
    expect(template).toContain(`[${INVITE_CODE_ALPHABET}]{${INVITE_CODE_LENGTH}}`)
    expect(template).toContain(`(?:@|%40)(${INVITE_TAG_RE.source.slice(1, -1)})`)
    expect(template).toContain(`"${ORIGIN_VERIFY_HEADER}"`)
    expect(template).toContain(`"${EDGE_VIEWER_IP_HEADER}"`)
    expect(template).toContain(BASIC_AUTH_CHALLENGE)
  })

  it("closes with the same invite code and tag shapes", () => {
    for (const shape of [/const INVITE_HOST_CODE = (.+)/, /const INVITE_HOST_TAG = (.+)/]) {
      const source = shape.exec(template)?.[1]
      expect(source).toBeTruthy()
      expect(closedSource).toContain(`= ${source}`)
    }
  })
})

describe("basic auth", () => {
  it("fails closed until the credential exists", async () => {
    const handler = loadHandler({ "origin-secret": SECRET })
    for (const uri of ["/", "/api/auth/get-session", "/invite/k7mv2xq"]) {
      const result = await handler(viewerRequest(uri))
      expect(isResponse(result) && result.statusCode, uri).toBe(503)
    }
  })

  it("serves without a credential once the gate is intentionally off", async () => {
    const handler = loadHandler({ "origin-secret": SECRET }, { basicAuthRequired: false })
    const result = await handler(viewerRequest("/"))
    expect(isResponse(result)).toBe(false)
    expect((result as CfRequest).uri).toBe("/index.html")
  })

  it("fails closed when the credential cannot be read, even with the gate off", async () => {
    for (const basicAuthRequired of [true, false]) {
      for (const [mode, host, uri] of [
        ["site", SITE_HOST, "/"],
        ["preview", `pr-1.${PREVIEW_HOST_SUFFIX}`, "/"],
        ["invite", INVITE_HOST, "/k7mv2xq"],
      ]) {
        const handler = loadHandler(ALL_KEYS, {
          basicAuthRequired,
          mode,
          siteHost: SITE_HOST,
          previewHostSuffix: PREVIEW_HOST_SUFFIX,
          unreadable: true,
        })
        const event = viewerRequest(uri)
        event.request.headers.host = { value: host }
        const result = await handler(event)
        expect(isResponse(result) && result.statusCode, `${mode} ${basicAuthRequired}`).toBe(503)
      }
    }
  })

  it("challenges without matching credentials", async () => {
    const handler = loadHandler(ALL_KEYS)
    const anonymous = await handler(viewerRequest("/"))
    expect(isResponse(anonymous) && anonymous.statusCode).toBe(401)
    expect(isResponse(anonymous) && anonymous.headers?.["www-authenticate"]?.value).toBe(
      BASIC_AUTH_CHALLENGE,
    )
    const wrong = await handler(viewerRequest("/", { authorization: "Basic bm90OnRoaXM=" }))
    expect(isResponse(wrong) && wrong.statusCode).toBe(401)
    const right = await handler(viewerRequest("/", { authorization: BASIC }))
    expect(isResponse(right)).toBe(false)
  })

  it("remembers a header login with a cookie that then passes on its own", async () => {
    const login = viewerRequest("/", { authorization: BASIC })
    const issued = issuedCookies(login)
    expect(Object.keys(issued)).toEqual([BASIC_AUTH_COOKIE])
    expect(issued[BASIC_AUTH_COOKIE].value).toMatch(/^[0-9a-f]{64}$/)
    expect(issued[BASIC_AUTH_COOKIE].attributes).toBe(
      "Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000",
    )

    const handler = loadHandler(ALL_KEYS)
    for (const uri of ["/", "/queue", "/api/auth/get-session"]) {
      const result = await handler(withCookies(viewerRequest(uri), issued))
      expect(isResponse(result), uri).toBe(false)
    }
    // Held already: nothing is issued twice.
    const again = viewerRequest("/", { authorization: BASIC })
    again.request.cookies = withCookies(again, issued).request.cookies
    expect(issuedCookies(again)).toEqual({})
  })

  it("refuses a cookie minted from any other credential, including a replaced one", async () => {
    const handler = loadHandler(ALL_KEYS)
    const wrong = issuedCookies(viewerRequest("/", { authorization: "Basic bm90OnRoaXM=" }))
    for (const cookies of [wrong, { [BASIC_AUTH_COOKIE]: { value: BASIC } }]) {
      const result = await handler(withCookies(viewerRequest("/"), cookies))
      expect(isResponse(result) && result.statusCode).toBe(401)
    }
    const rotated = loadHandler({ ...ALL_KEYS, "basic-auth": "Basic bmV3Om5ldw==" })
    const stale = issuedCookies(viewerRequest("/", { authorization: BASIC }))
    const result = await rotated(withCookies(viewerRequest("/"), stale))
    expect(isResponse(result) && result.statusCode).toBe(401)
  })

  it("the cookie neither arms nor disarms the gate", async () => {
    const cookies = issuedCookies(viewerRequest("/", { authorization: BASIC }))
    const required = await loadHandler({ "origin-secret": SECRET })(
      withCookies(viewerRequest("/"), cookies),
    )
    expect(isResponse(required) && required.statusCode).toBe(503)
    const open = loadHandler({ "origin-secret": SECRET }, { basicAuthRequired: false })
    for (const event of [viewerRequest("/"), withCookies(viewerRequest("/"), cookies)]) {
      expect(isResponse(await open(event))).toBe(false)
    }
  })

  it("issues nothing without basic credentials or on an error response", () => {
    expect(issuedCookies(viewerRequest("/"))).toEqual({})
    expect(issuedCookies(viewerRequest("/", { authorization: "Bearer abc" }))).toEqual({})
    expect(issuedCookies(viewerRequest("/", { authorization: BASIC }), 404)).toEqual({})
  })

  it("agrees with isPublicBasicAuthPath on what stays public", async () => {
    const handler = loadHandler(ALL_KEYS)
    const paths = [
      "/",
      "/og.png",
      "/push-sw.js",
      "/assets/index-abc123.js",
      "/api/auth/get-session",
      "/api/og-images/og/alice.png",
      "/invite/k7mv2xq",
      "/invite/@alice",
      "/api/invite-visit/k7mv2xq",
      "/api/admission/verify",
      "/api/admission",
      "/api/admission/verify/",
      "/api/registration/claimed",
      "/api/registration/claimed/",
      "/api/registration/reservation",
      "/api/reminders/unsubscribe",
      "/api/reminders/unsubscribe/",
      "/api/reminders",
      "/invite/k7mv2x",
      "/invite/k7mv2xqz",
      "/invite/aeiouae",
      "/invite/k7mv2xq/",
    ]
    for (const path of paths) {
      for (const method of ["GET", "HEAD", "POST", "OPTIONS"]) {
        const event = viewerRequest(path)
        event.request.method = method
        const result = await handler(event)
        const gated = isResponse(result) && result.statusCode === 401
        expect(gated, `${method} ${path}`).toBe(!isPublicBasicAuthPath(path, method))
      }
    }
  })
})

describe("API paths", () => {
  it("stamps the origin, pins the viewer address and site, keeping every other header", async () => {
    const handler = loadHandler(ALL_KEYS)
    const result = (await handler(
      viewerRequest("/api/auth/get-session", {
        "authorization": BASIC,
        "accept-language": "en-GB",
        "x-forwarded-for": "198.51.100.1",
        "x-forwarded-host": "evil.example",
        "x-vercel-ip-country": "XX",
        "x-vercel-ip-city": "Nowhere",
        [ORIGIN_VERIFY_HEADER]: "forged",
        [EDGE_VIEWER_IP_HEADER]: "198.51.100.2",
      }),
    )) as CfRequest
    expect(isResponse(result)).toBe(false)
    expect(result.uri).toBe("/api/auth/get-session")
    expect(result.headers[ORIGIN_VERIFY_HEADER]?.value).toBe(SECRET)
    expect(result.headers[EDGE_VIEWER_IP_HEADER]?.value).toBe(VIEWER_IP)
    expect(result.headers["x-forwarded-host"]?.value).toBe(SITE_HOST)
    expect(result.headers["x-forwarded-for"]).toBeUndefined()
    expect(result.headers["x-vercel-ip-country"]).toBeUndefined()
    expect(result.headers["x-vercel-ip-city"]).toBeUndefined()
    expect(result.headers.authorization?.value).toBe(BASIC)
    expect(result.headers["accept-language"]?.value).toBe("en-GB")
  })

  it("stamps the authenticated invite landing the same way, coded or tagged", async () => {
    const handler = loadHandler(ALL_KEYS)
    for (const uri of ["/invite/k7mv2xq", "/invite/@alice"]) {
      const result = (await handler(viewerRequest(uri, { authorization: BASIC }))) as CfRequest
      expect(isResponse(result), uri).toBe(false)
      expect(result.uri).toBe(uri)
      expect(result.headers[ORIGIN_VERIFY_HEADER]?.value).toBe(SECRET)
      expect(result.headers[EDGE_VIEWER_IP_HEADER]?.value).toBe(VIEWER_IP)
    }
  })

  it("fails closed without the origin secret, static paths unaffected", async () => {
    for (const handler of [
      loadHandler({ "basic-auth": BASIC }),
      loadHandler({}, { basicAuthRequired: false }),
    ]) {
      const api = await handler(viewerRequest("/api/eligibility/root", { authorization: BASIC }))
      expect(isResponse(api) && api.statusCode).toBe(503)
      const invite = await handler(
        viewerRequest("/invite/k7mv2xq", { authorization: BASIC }),
      )
      expect(isResponse(invite) && invite.statusCode).toBe(503)
      const page = await handler(viewerRequest("/", { authorization: BASIC }))
      expect(isResponse(page)).toBe(false)
    }
  })
})

describe("static paths", () => {
  it("rewrites extensionless navigations to the SPA entry", async () => {
    const handler = loadHandler(ALL_KEYS)
    for (const uri of ["/", "/waitlist", "/nested/path/", "/api"]) {
      const result = (await handler(viewerRequest(uri, { authorization: BASIC }))) as CfRequest
      expect(result.uri, uri).toBe("/index.html")
    }
  })

  it("leaves files and hashed assets alone", async () => {
    const handler = loadHandler(ALL_KEYS)
    const files = [
      "/og.png",
      "/push-sw.js",
      "/assets/index-abc.js",
      "/assets/bb-xyz.wasm",
      "/assets/noext",
    ]
    for (const uri of files) {
      const result = (await handler(viewerRequest(uri, { authorization: BASIC }))) as CfRequest
      expect(result.uri, uri).toBe(uri)
    }
  })

  it("does not stamp requests bound for S3", async () => {
    const handler = loadHandler(ALL_KEYS)
    const result = (await handler(
      viewerRequest("/", { authorization: BASIC, [ORIGIN_VERIFY_HEADER]: "forged" }),
    )) as CfRequest
    expect(result.headers[ORIGIN_VERIFY_HEADER]?.value).toBe("forged")
    expect(result.headers[EDGE_VIEWER_IP_HEADER]).toBeUndefined()
  })
})

describe("preview host", () => {
  const previewRequest = (uri: string, host = `pr-1482.${PREVIEW_HOST_SUFFIX}`) => {
    const event = viewerRequest(uri, { authorization: BASIC })
    event.request.headers.host = { value: host }
    return event
  }
  const handler = loadHandler(ALL_KEYS, {
    mode: "preview",
    previewHostSuffix: PREVIEW_HOST_SUFFIX,
  })

  it("maps the PR hostname to its static S3 prefix", async () => {
    for (const [uri, expected] of [
      ["/", "/previews/pr-1482/index.html"],
      ["/waitlist", "/previews/pr-1482/index.html"],
      ["/assets/index-abc.js", "/previews/pr-1482/assets/index-abc.js"],
      ["/push-sw.js", "/previews/pr-1482/push-sw.js"],
    ]) {
      const result = (await handler(previewRequest(uri))) as CfRequest
      expect(result.uri, uri).toBe(expected)
    }
  })

  it("leaves API paths unprefixed and stamps the preview host", async () => {
    const result = (await handler(previewRequest("/api/auth/get-session"))) as CfRequest
    expect(result.uri).toBe("/api/auth/get-session")
    expect(result.headers["x-forwarded-host"]?.value).toBe(`pr-1482.${PREVIEW_HOST_SUFFIX}`)
    expect(result.headers[ORIGIN_VERIFY_HEADER]?.value).toBe(SECRET)
  })

  it("rejects hosts outside the exact PR pattern", async () => {
    for (const host of [
      PREVIEW_HOST_SUFFIX,
      `pr-nope.${PREVIEW_HOST_SUFFIX}`,
      `pr-1482.evil-${PREVIEW_HOST_SUFFIX}`,
      "d111111abcdef8.cloudfront.net",
    ]) {
      const result = await handler(previewRequest("/", host))
      expect(isResponse(result) && result.statusCode, host).toBe(404)
    }
  })
})

describe("invite host", () => {
  const inviteRequest = (uri: string, headers: Record<string, string> = {}) => {
    const event = viewerRequest(uri, headers)
    event.request.headers.host = { value: INVITE_HOST }
    return event
  }

  it("rewrites <host>/<code> to the landing page, stamped for the site it belongs to", async () => {
    const handler = loadHandler(ALL_KEYS, { mode: "invite", siteHost: SITE_HOST })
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
    expect(result.headers["x-forwarded-host"]?.value).toBe(SITE_HOST)
    expect(result.headers.cookie?.value).toBe("ref=1")
  })

  it("rewrites <host>/@<tag> to the tag landing, the prefix kept and the case untouched", async () => {
    const handler = loadHandler(ALL_KEYS, { mode: "invite", siteHost: SITE_HOST })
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
      expect(result.headers["x-forwarded-host"]?.value).toBe(SITE_HOST)
    }
  })

  it("keeps the coded link coded, even when it spells a tag", async () => {
    const handler = loadHandler(ALL_KEYS, { mode: "invite", siteHost: SITE_HOST })
    const result = (await handler(inviteRequest("/chrs999", { authorization: BASIC }))) as CfRequest
    expect(result.uri).toBe("/invite/chrs999")
  })

  it("fails closed until the basic-auth credential exists", async () => {
    const handler = loadHandler(
      { "origin-secret": SECRET },
      { mode: "invite", siteHost: SITE_HOST },
    )
    for (const uri of ["/k7mv2xq", "/@alice"]) {
      const result = await handler(inviteRequest(uri))
      expect(isResponse(result) && result.statusCode, uri).toBe(503)
    }
  })

  it("challenges invite links without matching credentials", async () => {
    const handler = loadHandler(ALL_KEYS, { mode: "invite", siteHost: SITE_HOST })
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

  it("accepts the remembered login in place of the header", async () => {
    const handler = loadHandler(ALL_KEYS, { mode: "invite", siteHost: SITE_HOST })
    const login = inviteRequest("/k7mv2xq", { authorization: BASIC })
    const result = await handler(withCookies(login, issuedCookies(login)))
    expect(isResponse(result)).toBe(false)
    expect((result as CfRequest).uri).toBe("/invite/k7mv2xq")
  })

  it("serves invite links without credentials once the gate is intentionally off", async () => {
    const handler = loadHandler(
      { "origin-secret": SECRET },
      { basicAuthRequired: false, mode: "invite", siteHost: SITE_HOST },
    )
    const result = await handler(inviteRequest("/k7mv2xq"))
    expect(isResponse(result)).toBe(false)
  })

  it("sends every other path to the site", async () => {
    const handler = loadHandler(ALL_KEYS, { mode: "invite", siteHost: SITE_HOST })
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
      expect(isResponse(result) && result.headers?.location?.value, uri).toBe(
        `https://${SITE_HOST}${uri}`,
      )
    }
  })

  it("fails closed without the origin secret", async () => {
    const handler = loadHandler({ "basic-auth": BASIC }, { mode: "invite", siteHost: SITE_HOST })
    const result = await handler(inviteRequest("/k7mv2xq", { authorization: BASIC }))
    expect(isResponse(result) && result.statusCode).toBe(503)
  })
})

describe("closed campaign", () => {
  const WALLET = "https://wallet.example"
  const handler = vm.runInContext(
    `${closedSource.replace("${wallet_url}", WALLET)}\nhandler`,
    vm.createContext({}),
  ) as (event: CfEvent) => CfResponse

  it("sends every page to the wallet, carrying an invite link's code or tag", () => {
    for (const [uri, query] of [
      ["/", ""],
      ["/leaderboard", ""],
      ["/assets/index-abc.js", ""],
      ["/invite/k7mv2xq", "?invite=k7mv2xq"],
      ["/invite/@alice", "?invite=@alice"],
      ["/invite/not-a-link", ""],
      ["/k7mv2xq", "?invite=k7mv2xq"],
      ["/@HonkGoose", "?invite=@HonkGoose"],
      ["/%40alice", "?invite=@alice"],
      ["/@chrs999", "?invite=@chrs999"],
    ]) {
      const result = handler(viewerRequest(uri))
      expect(result.statusCode, uri).toBe(302)
      expect(result.headers?.location?.value, uri).toBe(`${WALLET}/${query}`)
    }
  })
})
