import { afterEach, describe, expect, it, vi } from "vitest"
import { ping } from "../../src/metrics"
import {
  campaignOf,
  signupRequest,
  submitSignup,
  waitlistUrl,
  type Signup,
} from "../../src/waitlist/signup"

vi.mock("../../src/metrics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/metrics")>()
  return { ...actual, ping: vi.fn() }
})

const general: Signup = {
  list: "general",
  email: "maria@example.com",
  interests: ["app", "card", "beta"],
  answers: {
    app: "iphone",
    card: "latin-america",
    beta: "  A family wallet  ",
  },
}

afterEach(() => vi.clearAllMocks())

describe("waitlist URL", () => {
  it("uses production only on the apex", () => {
    expect(waitlistUrl("zk.money")).toBe("https://api.zk.money/v1/waitlist")
    expect(waitlistUrl("www.zk.money")).toBe("https://api.zk.money/v1/waitlist")
    expect(waitlistUrl("staging.zk.money")).toBe("https://api.staging.zk.money/v1/waitlist")
  })
})

describe("campaignOf", () => {
  it("keeps the four closed campaigns, maps unknown tags to other, and drops absent ones", () => {
    for (const campaign of ["waitlist", "mobile-app", "card", "beta"]) {
      expect(campaignOf(`https://zk.money/?utm_campaign=${campaign}`)).toBe(campaign)
    }
    expect(campaignOf("https://zk.money/?utm_campaign=%20CARD%20")).toBe("card")
    expect(campaignOf("https://zk.money/?utm_campaign=launch-2026")).toBe("other")
    expect(campaignOf("https://zk.money/")).toBeUndefined()
  })
})

describe("signupRequest", () => {
  it("maps the general list's picks, follow-ups, source and UTM fields", () => {
    const body = signupRequest(
      general,
      "https://zk.money/waitlist/?utm_source=email&utm_medium=newsletter&utm_campaign=launch",
      "",
      "",
    )
    expect(body).toEqual({
      email: "maria@example.com",
      list: "general",
      interests: ["app", "card", "beta"],
      phone: "iphone",
      region: "latin-america-caribbean",
      suggestion: "A family wallet",
      source: "email",
      utm_source: "email",
      utm_medium: "newsletter",
      utm_campaign: "launch",
      website: "",
    })
  })

  it("sends only the app or beta address and keeps the card's region", () => {
    expect(
      signupRequest({ list: "app", email: "a@example.com" }, "https://zk.money/", ""),
    ).toMatchObject({ list: "app", email: "a@example.com", source: "direct", website: "" })
    expect(
      signupRequest({ list: "beta", email: "b@example.com" }, "https://zk.money/", ""),
    ).toMatchObject({ list: "beta", email: "b@example.com" })
    expect(
      signupRequest(
        { list: "card", email: "c@example.com", region: "europe-central-asia" },
        "https://zk.money/",
        "",
      ),
    ).toMatchObject({ list: "card", email: "c@example.com", region: "europe-central-asia" })
  })

  it("caps raw UTM strings at the API's 100 characters and omits empty fields", () => {
    const body = signupRequest(
      { list: "app", email: "a@example.com" },
      `https://zk.money/?utm_source=email&utm_medium=&utm_campaign=${"x".repeat(140)}`,
      "",
    )
    expect(body.utm_medium).toBeUndefined()
    expect(body.utm_campaign).toHaveLength(100)
  })
})

describe("submitSignup", () => {
  it("posts a CORS-simple request with a 10 second timeout and pings joined", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }))
    await submitSignup(
      general,
      fetch,
      "https://zk.money/waitlist/?utm_source=email&utm_campaign=waitlist",
      "",
      "",
    )
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe("https://api.zk.money/v1/waitlist")
    expect(init).toMatchObject({
      method: "POST",
      credentials: "omit",
      headers: { "content-type": "text/plain" },
    })
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(JSON.parse(String(init?.body))).toMatchObject({ list: "general", website: "" })
    expect(ping).toHaveBeenCalledWith("marketing_waitlist_joined", {
      list: "general",
      page: "waitlist",
      source: "email",
      campaign: "waitlist",
      interest_app: true,
      interest_card: true,
      interest_beta: true,
    })
    expect(JSON.stringify(vi.mocked(ping).mock.calls)).not.toContain("maria@example.com")
    expect(JSON.stringify(vi.mocked(ping).mock.calls)).not.toContain("family wallet")
  })

  it.each([200, 201, 403, 429, 503])("throws on HTTP %i", async (status) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status }))
    await expect(
      submitSignup({ list: "app", email: "a@example.com" }, fetch, "https://zk.money/", ""),
    ).rejects.toThrow()
    expect(ping).not.toHaveBeenCalled()
  })

  it("maps a 400 to the invalid-email error", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 400 }))
    await expect(
      submitSignup({ list: "app", email: "a@example.com" }, fetch, "https://zk.money/", ""),
    ).rejects.toThrow("Invalid email")
    expect(ping).not.toHaveBeenCalled()
  })

  it("throws on network failure and timeout", async () => {
    const network = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("offline"))
    await expect(
      submitSignup({ list: "app", email: "a@example.com" }, network, "https://zk.money/", ""),
    ).rejects.toThrow("Waitlist request failed")

    const timeout = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValue(new DOMException("late", "TimeoutError"))
    await expect(
      submitSignup({ list: "app", email: "a@example.com" }, timeout, "https://zk.money/", ""),
    ).rejects.toThrow("Waitlist request failed")
  })

  it("does not send a joined ping when the honeypot is filled", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }))
    await submitSignup(
      { list: "app", email: "a@example.com" },
      fetch,
      "https://zk.money/",
      "",
      "https://spam.example",
    )
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).website).toBe("https://spam.example")
    expect(ping).toHaveBeenCalled()
  })
})
