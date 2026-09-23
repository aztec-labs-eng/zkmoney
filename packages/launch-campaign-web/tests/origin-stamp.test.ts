import { afterEach, describe, expect, it, vi } from "vitest"
import middleware from "../middleware"
import { ORIGIN_VERIFY_HEADER } from "../lib/originTrust"

const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
const BASIC = `Basic ${Buffer.from("user:pass").toString("base64")}`

function overridden(res: Response | undefined): Set<string> {
  return new Set(
    res?.headers
      .get("x-middleware-override-headers")
      ?.split(",")
      .map((h) => h.trim()) ?? [],
  )
}

describe("edge origin stamp", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("keeps every incoming request header when it stamps a forwarded request", async () => {
    vi.stubEnv("CAMPAIGN_ORIGIN_SECRET", SECRET)
    vi.stubEnv("BASIC_AUTH_USER", "user")
    vi.stubEnv("BASIC_AUTH_PASS", "pass")

    const res = await middleware(
      new Request("https://launch.zk.money/api/invites/mine", {
        headers: { "authorization": BASIC, "cookie": "session=abc", "x-real-ip": "203.0.113.9" },
      }),
    )

    expect(res?.headers.get("x-middleware-next")).toBe("1")
    expect(res?.headers.get(`x-middleware-request-${ORIGIN_VERIFY_HEADER}`)).toBe(SECRET)
    expect(res?.headers.get("x-middleware-request-cookie")).toBe("session=abc")
    expect(res?.headers.get("x-middleware-request-authorization")).toBe(BASIC)
    expect(res?.headers.get("x-middleware-request-x-real-ip")).toBe("203.0.113.9")
    expect(overridden(res)).toEqual(
      new Set(["authorization", "cookie", "x-real-ip", ORIGIN_VERIFY_HEADER]),
    )
  })

  it("keeps every incoming request header on the invite-domain rewrite", async () => {
    vi.stubEnv("CAMPAIGN_ORIGIN_SECRET", SECRET)
    vi.stubEnv("INVITE_LINK_BASE_URL", "https://invite.zk.money")
    vi.stubEnv("CAMPAIGN_API_ORIGIN", "https://api.campaign.zk.money")

    const res = await middleware(
      new Request("https://invite.zk.money/k7mv2xq", { headers: { cookie: "ref=1" } }),
    )

    expect(res?.headers.get("x-middleware-rewrite")).toBe(
      "https://api.campaign.zk.money/invite/k7mv2xq",
    )
    expect(res?.headers.get("x-middleware-request-cookie")).toBe("ref=1")
    expect(res?.headers.get(`x-middleware-request-${ORIGIN_VERIFY_HEADER}`)).toBe(SECRET)
    expect(overridden(res)).toEqual(new Set(["cookie", ORIGIN_VERIFY_HEADER]))
  })

  it("a client-supplied stamp is replaced, never trusted", async () => {
    vi.stubEnv("CAMPAIGN_ORIGIN_SECRET", SECRET)

    const res = await middleware(
      new Request("https://launch.zk.money/api/eligibility/root", {
        headers: { [ORIGIN_VERIFY_HEADER]: "forged" },
      }),
    )

    expect(res?.headers.get(`x-middleware-request-${ORIGIN_VERIFY_HEADER}`)).toBe(SECRET)
  })

  it("without a secret the request passes untouched", async () => {
    expect(
      await middleware(
        new Request("https://launch.zk.money/api/eligibility/root", {
          headers: { cookie: "session=abc" },
        }),
      ),
    ).toBeUndefined()
  })
})
