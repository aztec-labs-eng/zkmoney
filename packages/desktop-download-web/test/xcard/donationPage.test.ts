import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { DONATION_CODE, GET, donationPage, walletOriginFor } from "../../api/donation-card"

const CODE = "A3J5zWm2bE7pQx9vTt4kLw0"
const HOST = "desktop-download-web-pr-2796-zkpassport.vercel.app"

function metas(html: string): Record<string, string> {
  return Object.fromEntries(
    [...html.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]*)" \/>/g)].map(
      ([, key, value]) => [key, value],
    ),
  )
}

const get = (path: string, host = HOST) => GET(new Request(`https://${host}${path}`))

describe("the donation link page", () => {
  it("names the card X frames for the code, at 480×480, with the poster", async () => {
    const response = get(`/api/donation-card?code=${CODE}&amount=50`)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8")
    const card = metas(await response.text())
    expect(card["twitter:card"]).toBe("player")
    expect(card["twitter:player"]).toBe(`https://${HOST}/xcard/donate/?d=${CODE}&amp;amount=50`)
    expect(card["twitter:player:width"]).toBe("480")
    expect(card["twitter:player:height"]).toBe("480")
    expect(card["twitter:image"]).toBe(`https://${HOST}/xcard/donate-poster.png`)
    expect(card["og:image"]).toBe(card["twitter:image"])
    expect(card["og:url"]).toBe(`https://${HOST}/d/${CODE}`)
    expect(card["og:title"]).toBe(card["twitter:title"])
  })

  it("embeds the card for a person, with a link to finish in that build's wallet", async () => {
    const html = await get(`/api/donation-card?code=${CODE}&amount=50`).text()
    expect(html).toContain(`<iframe src="https://${HOST}/xcard/donate/?d=${CODE}&amp;amount=50"`)
    expect(html).toContain(
      `href="https://wallet-pr-2796.preview.zk.money/d/${CODE}?amount=50" target="_blank" rel="noopener noreferrer"`,
    )
  })

  it("passes only a whole-dollar amount on", () => {
    for (const amount of ["", "-5", "5.5", "50&x=1", '50"><script>', "1234567890"]) {
      const card = metas(donationPage("https://h", "https://w", CODE, amount))
      expect(card["twitter:player"]).toBe(`https://h/xcard/donate/?d=${CODE}`)
    }
  })

  it("answers 404 to a malformed code before templating it", () => {
    for (const code of [
      "",
      "short",
      "A".repeat(65),
      `${CODE.slice(0, 20)}"x`,
      "%22%3E%3Cscript%3E",
      `${CODE}/x`,
    ]) {
      expect(DONATION_CODE.test(decodeURIComponent(code))).toBe(false)
      expect(get(`/api/donation-card?code=${encodeURIComponent(code)}`).status).toBe(404)
    }
  })

  it("opens a PR preview's own wallet preview, else production's, unless the host is told one", () => {
    expect(walletOriginFor(HOST, {})).toBe("https://wallet-pr-2796.preview.zk.money")
    expect(walletOriginFor("download.zk.money", {})).toBe("https://wallet.zk.money")
    expect(walletOriginFor("x.vercel.app", { VERCEL_GIT_PULL_REQUEST_ID: "12" })).toBe(
      "https://wallet-pr-12.preview.zk.money",
    )
    expect(
      walletOriginFor("download.staging.zk.money", {
        XCARD_WALLET_ORIGIN: "https://wallet.staging.zk.money/",
      }),
    ).toBe("https://wallet.staging.zk.money")
  })

  it("gives the card's build the same wallet, from the PR it builds for", () => {
    expect(walletOriginFor("", {})).toBe("https://wallet.zk.money")
    expect(walletOriginFor("", { XCARD_PR_NUMBER: "2796" })).toBe(
      "https://wallet-pr-2796.preview.zk.money",
    )
    expect(walletOriginFor("", { VERCEL_GIT_PULL_REQUEST_ID: "9" })).toBe(
      "https://wallet-pr-9.preview.zk.money",
    )
    expect(walletOriginFor("", { XCARD_PR_NUMBER: "9; x" })).toBe("https://wallet.zk.money")
    expect(walletOriginFor("", { XCARD_WALLET_ORIGIN: "https://w.example/" })).toBe(
      "https://w.example",
    )
  })

  it("escapes every templated value and builds the wallet's query on its own", () => {
    const html = donationPage('https://h"<x>&', "https://w", CODE, "50")
    expect(html).not.toContain('h"<x>')
    expect(html).toContain('content="https://h&quot;&lt;x&gt;&amp;/d/')
    expect(html).toContain(`href="https://w/d/${CODE}?amount=50"`)
    expect(donationPage("https://h", "https://w", CODE)).toContain(`href="https://w/d/${CODE}"`)
  })

  it("is what vercel.json sends /d/:code to, ahead of the not-found catch-all", () => {
    const { rewrites } = JSON.parse(
      readFileSync(new URL("../../vercel.json", import.meta.url), "utf8"),
    ) as { rewrites: { source: string; destination: string }[] }
    const page = rewrites.findIndex((rewrite) => rewrite.source === "/d/:code")
    const notFound = rewrites.findIndex((rewrite) => rewrite.destination === "/not-found.html")
    expect(rewrites[page]?.destination).toBe("/api/donation-card?code=:code")
    expect(notFound).toBeGreaterThan(page)
    expect(page).toBeGreaterThanOrEqual(0)
  })
})
