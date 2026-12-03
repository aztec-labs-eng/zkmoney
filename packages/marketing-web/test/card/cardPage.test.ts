import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { describe, expect, it } from "vitest"
import { mountCardPage, type WaitlistSubmission } from "../../src/card/cardPage"
import { CARD_REGIONS } from "../../src/card/regions"
import { fillCopy } from "../../src/fillCopy"
import { rewriteBaseLinks } from "../../vite.config"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

const PAGES = [
  {
    name: "waitlist",
    file: "card/index.html",
    canonical: "https://zk.money/card/",
    h1: "Tap to pay with zk.money.",
  },
  {
    name: "terms",
    file: "card/terms/index.html",
    canonical: "https://zk.money/card/terms/",
    h1: "Card Waitlist Terms",
  },
  {
    name: "privacy",
    file: "card/privacy/index.html",
    canonical: "https://zk.money/card/privacy/",
    h1: "Card Waitlist Privacy Policy",
  },
] as const

const ALLOWED_HOSTS = new Set(["wallet.zk.money", "docs.zk.money"])
const ALLOWED_INTERNAL_PATHS = new Set(["/", "/card/", "/card/terms/", "/card/privacy/"])

function parsePage(file: string) {
  const html = fillCopy(readFileSync(join(root, file), "utf-8"))
  const dom = new JSDOM(html, { url: "https://zk.money/card/" })
  return { html, dom, document: dom.window.document as unknown as Document }
}

describe("card pages shared invariants", () => {
  it.each(PAGES)(
    "$name ($file) renders valid headings, assets, links, and US copy",
    ({ file, canonical, h1 }) => {
      const { html, document } = parsePage(file)

      expect(html).not.toMatch(/\{\{|\}\}/)
      expect(document.querySelector("link[rel=canonical]")?.getAttribute("href")).toBe(canonical)

      const headings = document.querySelectorAll("h1")
      expect(headings).toHaveLength(1)
      expect(headings[0].textContent?.replace(/\s+/g, " ").trim()).toBe(h1)

      for (const br of document.querySelectorAll("h1 br, h2 br, h3 br")) {
        expect(br.previousSibling?.textContent, br.parentElement!.outerHTML).toMatch(/\s$/)
      }

      for (const img of document.querySelectorAll("img")) {
        const src = img.getAttribute("src")!
        expect(existsSync(join(root, "public", src)), src).toBe(true)
        const alt = img.getAttribute("alt")
        expect(alt, img.outerHTML).not.toBeNull()
        if (alt === "") expect(img.getAttribute("aria-hidden"), img.outerHTML).toBe("true")
      }

      for (const a of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
        const href = a.getAttribute("href")!
        if (href.startsWith("#")) {
          expect(document.getElementById(href.slice(1)), href).not.toBeNull()
        } else if (href.startsWith("mailto:")) {
          expect(href).toBe("mailto:company@obsidion.xyz")
        } else if (/^[a-z]+:/i.test(href)) {
          const url = new URL(href)
          expect(url.protocol, href).toBe("https:")
          expect(ALLOWED_HOSTS.has(url.hostname), href).toBe(true)
        } else {
          expect(ALLOWED_INTERNAL_PATHS.has(href), href).toBe(true)
        }
      }

      const previewHtml = rewriteBaseLinks(html, "/previews/marketing-pr-99/")
      expect(previewHtml).not.toMatch(/href="\/(card\/(terms\/|privacy\/)?)?"/)

      const text = (document.body.textContent ?? "").replaceAll(
        "BVI International Arbitration Centre",
        "",
      )
      expect(text).not.toMatch(/\b(authorise|finalise|colour|behaviour|centre|fulfilment)\b/i)
      // Public copy stays issuer- and network-agnostic.
      expect(text).not.toMatch(/\b(Rain|Reap|Wirex|Third National|Visa|Mastercard)\b/i)
      for (const btn of document.querySelectorAll(".btn")) {
        expect(btn.textContent).not.toMatch(/money/i)
      }
    },
  )
})

describe("card waitlist form and CRO mechanics", () => {
  it("keeps header free of competing CTAs and exposes strictly email + 7 regions with legal links", () => {
    const { document } = parsePage("card/index.html")
    const headerLinks = Array.from(
      document.querySelectorAll<HTMLAnchorElement>("header a[href]"),
    ).map((a) => a.getAttribute("href"))
    expect(headerLinks).toEqual(["/"])

    const form = document.querySelector<HTMLFormElement>("[data-waitlist-form]")!
    const fields = form.querySelectorAll("input, select, textarea")
    expect(fields).toHaveLength(2)
    expect(fields[0].getAttribute("type")).toBe("email")
    expect(fields[1].tagName).toBe("SELECT")

    const select = fields[1] as HTMLSelectElement
    const options = Array.from(select.options)
      .filter((o) => !o.disabled)
      .map((o) => o.value)

    expect(options).toEqual([
      "East Asia and Pacific",
      "Europe and Central Asia",
      "Latin America and the Caribbean",
      "Middle East, North Africa, Afghanistan and Pakistan",
      "North America",
      "South Asia",
      "Sub-Saharan Africa",
    ])
    expect(options).toEqual([...CARD_REGIONS])

    const legalLinks = Array.from(
      form.querySelectorAll<HTMLAnchorElement>(".waitlist-legal a"),
    ).map((a) => a.getAttribute("href"))
    expect(legalLinks).toEqual(["/card/terms/", "/card/privacy/"])
  })

  it.each([
    {
      label: "missing email",
      email: "   ",
      region: "North America",
      expectedError: "Enter your email address.",
      invalidField: "email",
    },
    {
      label: "malformed email",
      email: "not-an-email",
      region: "North America",
      expectedError: "Enter a valid email address.",
      invalidField: "email",
    },
    {
      label: "unselected region",
      email: "alice@example.com",
      region: "",
      expectedError: "Select your region.",
      invalidField: "region",
    },
  ])(
    "rejects $label with an inline alert",
    async ({ email, region, expectedError, invalidField }) => {
      const { dom, document } = parsePage("card/index.html")
      const submitted: WaitlistSubmission[] = []
      mountCardPage(document, {
        pageHref: "https://zk.money/card/",
        referrer: "",
        submit: async (entry) => {
          submitted.push(entry)
        },
      })

      const form = document.querySelector<HTMLFormElement>("[data-waitlist-form]")!
      const emailInput = form.querySelector<HTMLInputElement>('input[name="email"]')!
      const regionSelect = form.querySelector<HTMLSelectElement>('select[name="region"]')!
      const errorBox = form.querySelector<HTMLElement>("[data-waitlist-error]")!

      emailInput.value = email
      regionSelect.value = region

      form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
      await Promise.resolve()

      expect(submitted).toEqual([])
      expect(errorBox.hidden).toBe(false)
      expect(errorBox.textContent).toBe(expectedError)
      const target = invalidField === "email" ? emailInput : regionSelect
      expect(target.getAttribute("aria-invalid")).toBe("true")
    },
  )

  it("validates inline on blur/input, confirms with share link copy, and resets cleanly", async () => {
    const { dom, document } = parsePage("card/index.html")
    const submitted: WaitlistSubmission[] = []
    const copied: string[] = []
    mountCardPage(document, {
      pageHref: "https://zk.money/card/?utm_source=x-post",
      referrer: "https://x.com/zk_money",
      copyText: async (text) => {
        copied.push(text)
        return true
      },
      submit: async (entry) => {
        submitted.push(entry)
      },
    })

    const walletLink = document.querySelector<HTMLAnchorElement>(
      'a[href^="https://wallet.zk.money"]',
    )!
    expect(walletLink.href).toBe("https://wallet.zk.money/?utm_source=x-post&via=site")

    const form = document.querySelector<HTMLFormElement>("[data-waitlist-form]")!
    const emailInput = form.querySelector<HTMLInputElement>('input[name="email"]')!
    const validMark = form.querySelector<HTMLElement>("[data-email-valid]")!
    const regionSelect = form.querySelector<HTMLSelectElement>('select[name="region"]')!
    const errorBox = form.querySelector<HTMLElement>("[data-waitlist-error]")!
    const doneBox = document.querySelector<HTMLElement>("[data-waitlist-done]")!
    const doneRegion = document.querySelector<HTMLElement>("[data-waitlist-done-region]")!
    const shareBtn = document.querySelector<HTMLButtonElement>("[data-waitlist-share]")!
    const resetBtn = document.querySelector<HTMLButtonElement>("[data-waitlist-reset]")!

    emailInput.value = "incomplete@"
    emailInput.dispatchEvent(new dom.window.Event("blur"))
    expect(errorBox.hidden).toBe(false)
    expect(validMark.hidden).toBe(true)

    emailInput.value = "  Alice@Example.com "
    emailInput.dispatchEvent(new dom.window.Event("input"))
    expect(errorBox.hidden).toBe(true)
    expect(validMark.hidden).toBe(false)

    regionSelect.value = "Europe and Central Asia"
    form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))

    expect(submitted).toEqual([{ email: "alice@example.com", region: "Europe and Central Asia" }])
    expect(form.hidden).toBe(true)
    expect(doneBox.hidden).toBe(false)
    expect(doneRegion.textContent).toBe("Europe and Central Asia")

    shareBtn.click()
    await new Promise((r) => setTimeout(r, 0))
    expect(copied).toEqual(["https://zk.money/card/"])
    expect(shareBtn.dataset.copied).toBe("true")
    expect(shareBtn.textContent).toBe("Link copied")

    resetBtn.click()
    expect(doneBox.hidden).toBe(true)
    expect(form.hidden).toBe(false)
    expect(emailInput.value).toBe("")
    expect(validMark.hidden).toBe(true)
    expect(shareBtn.dataset.copied).toBeUndefined()
  })
})

describe("card legal drafts", () => {
  it.each([
    {
      file: "card/terms/index.html",
      mustContain: [
        "Pending legal review",
        "Obsidion Labs Limited",
        "non-binding expression of interest",
        "United Kingdom",
        "State of New York",
        "BVI International Arbitration Centre",
        "British Virgin Islands",
        "company@obsidion.xyz",
      ],
    },
    {
      file: "card/privacy/index.html",
      mustContain: [
        "Pending legal review",
        "Obsidion Labs Limited",
        "never linked by Obsidion Labs to on-chain activity",
        "East Asia and Pacific",
        "Sub-Saharan Africa",
        "Data Controller",
        "California Consumer Privacy Act",
        "British Virgin Islands",
        "company@obsidion.xyz",
      ],
    },
  ])("$file carries required legal clauses and pending-review notice", ({ file, mustContain }) => {
    const { document } = parsePage(file)
    const text = document.body.textContent?.replace(/\s+/g, " ") ?? ""
    for (const phrase of mustContain) {
      expect(text).toContain(phrase)
    }
  })
})
