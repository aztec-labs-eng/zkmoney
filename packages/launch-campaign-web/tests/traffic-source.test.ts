import { describe, expect, it } from "vitest"
import { generatePrivateKey } from "viem/accounts"
import { resolveTrafficSource } from "../src/lib/trafficSource"
import { sourceFromCookieHeader } from "../src/api/trafficSource"
import { createTestBackend, signInWithSiwe, testSigner } from "./helpers"

const LANDING = "https://launch.zk.money/"

describe("resolveTrafficSource", () => {
  it("prefers an in-vocabulary utm_source over everything else", () => {
    expect(
      resolveTrafficSource({
        url: `${LANDING}?utm_source=email&invite=abc123`,
        referrer: "https://x.com/zkmoney",
        cookies: "lcw_src=x-ads",
      }),
    ).toBe("email")
  })

  it("drops out-of-vocabulary utm_source values (closed set, never raw strings)", () => {
    expect(
      resolveTrafficSource({ url: `${LANDING}?utm_source=facebook`, referrer: "", cookies: "" }),
    ).toBe("direct")
    // utm_source=direct is not an attribution signal — a stored channel still stands.
    expect(
      resolveTrafficSource({
        url: `${LANDING}?utm_source=direct`,
        referrer: "",
        cookies: "lcw_src=email",
      }),
    ).toBe("email")
  })

  it("infers invite from the ?invite arrival and x-post from X referrers", () => {
    expect(
      resolveTrafficSource({ url: `${LANDING}?invite=abc123`, referrer: "", cookies: "" }),
    ).toBe("invite")
    for (const ref of ["https://x.com/p/1", "https://twitter.com/p/1", "https://t.co/abc"]) {
      expect(resolveTrafficSource({ url: LANDING, referrer: ref, cookies: "" })).toBe("x-post")
    }
    expect(
      resolveTrafficSource({ url: LANDING, referrer: "https://example.com/x.com", cookies: "" }),
    ).toBe("direct")
    expect(resolveTrafficSource({ url: LANDING, referrer: "not a url", cookies: "" })).toBe(
      "direct",
    )
  })

  it("falls back to the stored cookie, then direct", () => {
    expect(resolveTrafficSource({ url: LANDING, referrer: "", cookies: "lcw_src=x-ads" })).toBe(
      "x-ads",
    )
    expect(resolveTrafficSource({ url: LANDING, referrer: "", cookies: "lcw_src=garbage" })).toBe(
      "direct",
    )
    expect(resolveTrafficSource({ url: LANDING, referrer: "", cookies: "" })).toBe("direct")
  })
})

describe("sourceFromCookieHeader", () => {
  it("accepts only the closed vocabulary, never direct (absence means direct)", () => {
    expect(sourceFromCookieHeader("lcw_src=email; other=1")).toBe("email")
    expect(sourceFromCookieHeader("lcw_src=x-post")).toBe("x-post")
    expect(sourceFromCookieHeader("lcw_src=direct")).toBe(null)
    expect(sourceFromCookieHeader("lcw_src=<script>")).toBe(null)
    expect(sourceFromCookieHeader(null)).toBe(null)
  })
})

describe("sign-up persistence", () => {
  it("stamps signup_source from the lcw_src cookie, beside invite attribution", async () => {
    const backend = await createTestBackend()
    await signInWithSiwe(backend, testSigner(generatePrivateKey()), {
      extraCookies: "lcw_src=email",
    })
    const row = backend.db.database
      .prepare(`select "signup_source" from "user" order by "created_at" desc limit 1`)
      .get() as { signup_source: string | null }
    expect(row.signup_source).toBe("email")
  })

  it("leaves signup_source null for untagged sign-ups and hostile cookie values", async () => {
    const backend = await createTestBackend()
    await signInWithSiwe(backend, testSigner(generatePrivateKey()), {
      extraCookies: "lcw_src=https%3A%2F%2Fevil.example",
    })
    const row = backend.db.database
      .prepare(`select "signup_source" from "user" order by "created_at" desc limit 1`)
      .get() as { signup_source: string | null }
    expect(row.signup_source).toBe(null)
  })
})
