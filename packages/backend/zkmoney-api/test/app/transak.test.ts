import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { resolveTransak } from "../../src/transak.js"

const env = {
  TRANSAK_API_KEY: "key",
  TRANSAK_API_SECRET: "secret",
  TRANSAK_REFERRER_DOMAIN: "wallet.dev.zk.money",
}

const respond = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const token = () => ({ data: { accessToken: "token", expiresAt: Date.now() / 1000 + 3600 } })

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const urls = () => fetchMock.mock.calls.map(([url]) => String(url))

describe("resolveTransak", () => {
  it("is off until every required var is set", () => {
    expect(resolveTransak({})).toBeUndefined()
    expect(resolveTransak({ ...env, TRANSAK_API_SECRET: "REPLACE" })).toBeUndefined()
    expect(resolveTransak({ ...env, TRANSAK_REFERRER_DOMAIN: undefined })).toBeUndefined()
    expect(resolveTransak(env)).toBeDefined()
  })

  it("mints a session for the viewer's address under the configured domain", async () => {
    fetchMock.mockResolvedValueOnce(respond(200, token()))
    fetchMock.mockResolvedValueOnce(respond(200, { data: { widgetUrl: "https://widget" } }))

    expect(await resolveTransak(env)!.widgetUrl("203.0.113.7")).toBe("https://widget")

    const init = fetchMock.mock.calls[1]![1]!
    const headers = init.headers as Record<string, string>
    expect(headers["x-user-ip"]).toBe("203.0.113.7")
    expect(headers["access-token"]).toBe("token")
    const { widgetParams } = JSON.parse(init.body as string) as {
      widgetParams: Record<string, unknown>
    }
    expect(widgetParams).toMatchObject({
      referrerDomain: "wallet.dev.zk.money",
      productsAvailed: "SELL",
      walletRedirection: true,
    })
  })

  it("reuses the access token until it nears expiry", async () => {
    fetchMock.mockResolvedValueOnce(respond(200, token()))
    fetchMock.mockImplementation(async () => respond(200, { data: { status: "PROCESSING" } }))

    const transak = resolveTransak(env)!
    await transak.order("id")
    await transak.order("id")

    expect(urls().filter((url) => url.endsWith("/refresh-token"))).toHaveLength(1)
  })

  it("returns only the order fields the wallet shows", async () => {
    fetchMock.mockResolvedValueOnce(respond(200, token()))
    fetchMock.mockResolvedValueOnce(
      respond(200, {
        data: { status: "COMPLETED", fiatAmount: 11, walletAddress: "0xabc", userId: "person" },
      }),
    )

    expect(await resolveTransak(env)!.order("id")).toEqual({
      status: "COMPLETED",
      fiatAmount: 11,
      autoExpiresAt: undefined,
      fiatCurrency: undefined,
    })
  })

  it("logs Transak's message, never the body", async () => {
    fetchMock.mockResolvedValueOnce(respond(200, token()))
    fetchMock.mockResolvedValueOnce(
      respond(403, { error: { message: "IP not whitelisted" }, email: "person@example.com" }),
    )

    expect(await resolveTransak(env)!.widgetUrl("203.0.113.7")).toBeUndefined()

    const logged = vi.mocked(console.error).mock.calls.flat().join(" ")
    expect(logged).toContain("403: IP not whitelisted")
    expect(logged).not.toContain("person@example.com")
  })

  it("returns undefined when the network fails", async () => {
    fetchMock.mockRejectedValue(new Error("offline"))
    const transak = resolveTransak(env)!
    expect(await transak.widgetUrl("203.0.113.7")).toBeUndefined()
    expect(await transak.order("id")).toBeUndefined()
  })
})
