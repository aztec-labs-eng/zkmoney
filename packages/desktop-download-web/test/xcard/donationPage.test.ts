import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { GET, donationPage, donationQuery, walletOriginFor } from "../../api/donation-card"

const TO = "0x12f61AB980C463C3eCf53fAD0611eA385d15B866"
const LINK = new URLSearchParams({ to: TO, title: "SEAL", terms: "https://example.org/terms" })
const HOST = "desktop-download-web-pr-2796-zkpassport.vercel.app"

function metas(html: string): Record<string, string> {
  return Object.fromEntries(
    [...html.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]*)" \/>/g)].map(
      ([, key, value]) => [key, value],
    ),
  )
}

const get = (query: string, host = HOST) =>
  GET(new Request(`https://${host}/api/donation-card?${query}`))
const html = (text: string) => text.replace(/&/g, "&amp;")

describe("the donation link page", () => {
  it("names the card X frames for the link, at 480×480, with the poster, and embeds it for a person with a link to that build's wallet", async () => {
    const response = get(`${LINK}&amount=50`)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8")
    const page = await response.text()
    const query = html(`${LINK}&amount=50`)
    expect(page).toContain(`<iframe src="https://${HOST}/xcard/donate/?${query}"`)
    expect(page).toContain(
      `href="https://wallet-pr-2796.preview.zk.money/d?${query}" target="_blank" rel="noopener noreferrer"`,
    )
    const card = metas(page)
    expect(card["twitter:card"]).toBe("player")
    expect(card["twitter:player"]).toBe(`https://${HOST}/xcard/donate/?${query}`)
    expect(card["twitter:player:width"]).toBe("480")
    expect(card["twitter:player:height"]).toBe("480")
    expect(card["twitter:image"]).toBe(`https://${HOST}/xcard/donate-poster.png`)
    expect(card["og:image"]).toBe(card["twitter:image"])
    expect(card["og:url"]).toBe(html(`https://${HOST}/d?${LINK}`))
    expect(card["og:title"]).toBe(card["twitter:title"])
  })

  it("answers 404 to a query that can't be a link", () => {
    for (const query of [
      "",
      `title=SEAL`,
      `to=${TO}`,
      `to=0x1234&title=SEAL`,
      `to=${TO}x&title=SEAL`,
      `to=${TO}&title=${"t".repeat(65)}`,
    ])
      expect(get(query).status).toBe(404)
  })

  it("passes on only the link's own fields, and terms within the cap", () => {
    const query = new URLSearchParams({ to: TO, title: "SEAL", d: "x", terms: "t".repeat(301) })
    expect(String(donationQuery(query))).toBe(
      String(new URLSearchParams({ to: TO, title: "SEAL" })),
    )
  })

  it("opens a PR preview's own wallet preview, else production's, unless told one, for the page and the card's build", () => {
    const cases: [string, Record<string, string>, string][] = [
      [HOST, {}, "https://wallet-pr-2796.preview.zk.money"],
      ["download.zk.money", {}, "https://wallet.zk.money"],
      [
        "x.vercel.app",
        { VERCEL_GIT_PULL_REQUEST_ID: "12" },
        "https://wallet-pr-12.preview.zk.money",
      ],
      ["", { XCARD_PR_NUMBER: "2796" }, "https://wallet-pr-2796.preview.zk.money"],
      ["", { XCARD_PR_NUMBER: "9; x" }, "https://wallet.zk.money"],
      [HOST, { XCARD_WALLET_ORIGIN: "https://w.example/" }, "https://w.example"],
    ]
    for (const [host, env, wallet] of cases) expect(walletOriginFor(host, env)).toBe(wallet)
  })

  it("escapes every templated value and passes only a whole-dollar amount on", () => {
    const hostile = new URLSearchParams({ to: TO, title: '"><script>x</script>' })
    const page = donationPage('https://h"<x>&', "https://w", hostile, "50")
    expect(page).not.toContain('h"<x>')
    expect(page).not.toContain("<script>x")
    expect(page).toContain('content="https://h&quot;&lt;x&gt;&amp;/d?')
    for (const amount of [undefined, "", "-5", "5.5", "50&x=1", '50"><script>', "1234567890"]) {
      const shown = donationPage("https://h", "https://w", LINK, amount)
      expect(metas(shown)["twitter:player"]).toBe(html(`https://h/xcard/donate/?${LINK}`))
      expect(shown).toContain(`href="${html(`https://w/d?${LINK}`)}"`)
    }
  })

  it("is what vercel.json sends /d to, ahead of the not-found catch-all", () => {
    const { rewrites } = JSON.parse(
      readFileSync(new URL("../../vercel.json", import.meta.url), "utf8"),
    ) as { rewrites: { source: string; destination: string }[] }
    const page = rewrites.findIndex((rewrite) => rewrite.source === "/d")
    const notFound = rewrites.findIndex((rewrite) => rewrite.destination === "/not-found.html")
    expect(rewrites[page]?.destination).toBe("/api/donation-card")
    expect(notFound).toBeGreaterThan(page)
    expect(page).toBeGreaterThanOrEqual(0)
  })
})
