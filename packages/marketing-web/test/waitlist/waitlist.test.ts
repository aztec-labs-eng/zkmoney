import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fillCopy } from "../../src/fillCopy"
import { emailProblem } from "../../src/waitlist/email"
import { InvalidEmailError, type Signup } from "../../src/waitlist/signup"
import { mountWaitlist } from "../../src/waitlist/waitlist"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

const PAGES = [
  { list: "general", folder: "waitlist" },
  { list: "app", folder: "mobile-app" },
  { list: "card", folder: "card" },
  { list: "beta", folder: "beta" },
] as const

const html = (folder: string) => fillCopy(readFileSync(join(root, folder, "index.html"), "utf-8"))

describe("emailProblem", () => {
  it.each([
    ["maria@example.com", undefined],
    ["  maria@example.com  ", undefined],
    ["first.last+news@mail.example.co.uk", undefined],
    ["o'neil@example.org", undefined],
    ["", "missing"],
    ["   ", "missing"],
    ["maria", "invalid"],
    ["maria@", "invalid"],
    ["@example.com", "invalid"],
    ["maria@example", "invalid"],
    ["maria@example.c", "invalid"],
    ["maria@@example.com", "invalid"],
    ["maria @example.com", "invalid"],
    ["maria@example..com", "invalid"],
    ["maria@-example.com", "invalid"],
    ["maria@example.com.", "invalid"],
    [`${"a".repeat(250)}@example.com`, "invalid"],
  ])("reads %j as %s", (value, problem) => {
    expect(emailProblem(value)).toBe(problem)
  })
})

describe.each(PAGES)("the $folder page", ({ list, folder }) => {
  const document = new JSDOM(html(folder)).window.document as unknown as Document
  const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))
  const meta = (selector: string) => document.querySelector(selector)?.getAttribute("content")

  it("signs up to its own list, with one h1 that reads as one sentence", () => {
    expect(document.body.dataset.waitlist).toBe(list)
    expect(document.querySelectorAll("h1")).toHaveLength(1)
    for (const br of document.querySelectorAll("h1 br"))
      expect(br.previousSibling?.textContent).toMatch(/\s$/)
  })

  it("links only to real pages on this site, the wallet and the legal pages, over https", () => {
    for (const a of anchors) {
      const href = a.getAttribute("href")!
      if (href.startsWith("/")) {
        const url = new URL(href, "https://zk.money")
        expect(existsSync(join(root, url.pathname, "index.html")), href).toBe(true)
        continue
      }
      const url = new URL(href)
      expect(url.protocol, href).toBe("https:")
      expect(["wallet.zk.money", "docs.zk.money"], href).toContain(url.hostname)
      expect(a.getAttribute("target"), href).toBeNull()
    }
  })

  it("sends Create account to the wallet and offers the other lists once joined", () => {
    const joined = document.querySelector<HTMLElement>("[data-joined]")!
    const links = Array.from(joined.querySelectorAll<HTMLAnchorElement>("a"))
      .filter((a) => !a.hidden)
      .map((a) => a.getAttribute("href"))
    const others = PAGES.filter(
      (page) =>
        page.list !== list &&
        page.list !== "card" &&
        (list === "general" || page.list !== "general"),
    ).map((page) =>
      list === "general"
        ? `/waitlist/?interest=${page.list === "app" ? "app" : page.list}`
        : `/${page.folder}/`,
    )
    expect(links).toEqual(["https://wallet.zk.money/?flow=create", ...others])
  })

  it("references only images that ship in public/, hidden from screen readers when decorative", () => {
    const images = Array.from(document.querySelectorAll("img"))
    expect(images.length).toBeGreaterThan(0)
    for (const img of images) {
      const src = img.getAttribute("src")!
      expect(existsSync(join(root, "public", src)), src).toBe(true)
      expect(img.getAttribute("alt"), src).toBe("")
      expect(img.getAttribute("aria-hidden"), src).toBe("true")
    }
    for (const link of document.querySelectorAll('link[rel~="icon"], link[rel="preload"]'))
      expect(existsSync(join(root, "public", link.getAttribute("href")!))).toBe(true)
  })

  it("labels every field and names none, so a submit without JavaScript sends nothing", () => {
    const controls = Array.from(document.querySelectorAll("input, select, textarea"))
    expect(controls.length).toBeGreaterThanOrEqual(list === "card" ? 2 : 1)
    if (list === "general") {
      const picks = document.querySelectorAll<HTMLInputElement>(
        '[data-interests] input[type="checkbox"]',
      )
      expect(
        Array.from(picks)
          .filter((input) => !input.closest<HTMLElement>("[data-interest-option]")?.hidden)
          .map((input) => input.value),
      ).toEqual(["app", "beta"])
      expect(document.querySelector<HTMLElement>('[data-interest-option="card"]')?.hidden).toBe(true)
      expect(
        document
          .querySelector<HTMLElement>('[data-interest-option="card"] [data-follow]')
          ?.hasAttribute("inert"),
      ).toBe(true)
      expect(document.querySelector("form")!.hasAttribute("action")).toBe(false)
      expect(document.querySelector("form")!.method).toBe("get")
      expect(document.querySelector("[data-general-region]")).not.toBeNull()
      expect(controls[0]).toBe(document.querySelector("[data-email]"))
      expect(controls.at(-1)).toBe(document.querySelector("[data-website]"))
      expect(controls.at(-2)).toBe(document.querySelector("#wl-general-feature"))
      expect(
        document
          .querySelector("[data-interests]")!
          .contains(document.querySelector("#wl-interests-error")),
      ).toBe(true)
      expect(document.querySelector("[data-interests]")!.getAttribute("aria-describedby")).toBe(
        "wl-interests-error",
      )
    }
    const trap = document.querySelector<HTMLInputElement>("[data-website]")!
    expect(trap.hasAttribute("name")).toBe(false)
    expect(trap.closest("label")?.textContent).toContain("Leave this field empty")
    for (const control of controls) {
      if (control.id)
        expect(document.querySelector(`label[for="${control.id}"]`), control.id).not.toBeNull()
      else if (!control.hasAttribute("data-website"))
        expect(control.closest("label"), control.outerHTML).not.toBeNull()
      expect(control.hasAttribute("name"), control.id).toBe(false)
    }
  })

  it("shows the form and hides the joined state before its script runs", () => {
    expect(document.querySelector<HTMLElement>("[data-pitch]")!.hidden).toBe(false)
    expect(document.querySelector<HTMLElement>("[data-joined]")!.hidden).toBe(true)
  })

  it("carries its own canonical address and matching search and social metadata", () => {
    const address = `https://zk.money/${folder}/`
    expect(document.querySelector("link[rel=canonical]")?.getAttribute("href")).toBe(address)
    expect(meta('meta[property="og:url"]')).toBe(address)
    expect(meta('meta[property="og:image"]')).toBe("https://zk.money/og.png")
    expect(meta('meta[property="og:title"]')).toBe(document.title)
    expect(meta('meta[name="twitter:title"]')).toBe(document.title)
    const description = meta('meta[name="description"]')
    expect(description).toBeTruthy()
    expect(meta('meta[property="og:description"]')).toBe(description)
    expect(meta('meta[name="twitter:description"]')).toBe(description)
  })
})

describe("the form", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  interface Mount {
    folder?: string
    submit?: (signup: Signup) => Promise<void>
    recalled?: string
    href?: string
  }

  function mount({ folder = "mobile-app", submit, recalled, href }: Mount = {}) {
    const { window } = new JSDOM(html(folder))
    const document = window.document
    const signups: Signup[] = []
    const remembered: string[] = []
    mountWaitlist({
      root: document.body,
      submit:
        submit ??
        (async (signup) => {
          signups.push(signup)
        }),
      recall: () => recalled,
      remember: (email) => void remembered.push(email),
      href,
    })
    const field = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
    const email = field<HTMLInputElement>("[data-email]")
    const region = document.querySelector<HTMLSelectElement>("[data-region]")
    return {
      document,
      signups,
      remembered,
      email,
      region,
      error: (name: string) => field(`[data-error="${name}"]`).textContent,
      joined: () => !field("[data-joined]").hidden && field("[data-pitch]").hidden,
      type: (control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) => {
        control.value = value
        control.dispatchEvent(new window.Event(control.tagName === "SELECT" ? "change" : "input"))
      },
      follow: (interest: string) => {
        const radio = document.querySelector<HTMLInputElement>(
          `[data-interest-option="${interest}"] input[type="radio"]`,
        )
        if (radio) radio.checked = true
        const select = document.querySelector<HTMLSelectElement>(
          `[data-interest-option="${interest}"] select`,
        )
        if (select) select.value = "europe-central-asia"
        const textarea = document.querySelector<HTMLTextAreaElement>(
          `[data-interest-option="${interest}"] textarea`,
        )
        if (textarea) textarea.value = "A private way to split bills"
      },
      send: async () => {
        field<HTMLFormElement>("[data-form]").requestSubmit()
        await vi.runAllTimersAsync()
      },
    }
  }

  it.each([
    ["no email", ""],
    ["an address without a domain", "maria@"],
  ])("keeps the form on %s, says what to fix and focuses the email", async (_, value) => {
    const page = mount()
    page.type(page.email, value)
    await page.send()
    expect(page.joined()).toBe(false)
    expect(page.signups).toEqual([])
    expect(page.error("email")).not.toBe("")
    expect(page.email.getAttribute("aria-invalid")).toBe("true")
    expect(page.document.activeElement).toBe(page.email)
  })

  it("clears an email error as soon as the address is fixed", async () => {
    const page = mount()
    page.type(page.email, "maria@example")
    await page.send()
    page.type(page.email, "maria@example.com")
    expect(page.error("email")).toBe("")
    expect(page.email.hasAttribute("aria-invalid")).toBe(false)
  })

  it("asks the Card list for a region, focusing the first field to fix", async () => {
    const page = mount({ folder: "card" })
    await page.send()
    expect(page.error("email")).not.toBe("")
    expect(page.error("region")).not.toBe("")
    expect(page.document.activeElement).toBe(page.email)

    page.type(page.email, "maria@example.com")
    await page.send()
    expect(page.joined()).toBe(false)
    expect(page.error("region")).not.toBe("")
    expect(page.document.activeElement).toBe(page.region)
  })

  it("trims the optional feature suggestion and omits it when empty", async () => {
    const page = mount({ folder: "waitlist" })
    page.type(page.email, "maria@example.com")
    const beta = page.document.querySelector<HTMLInputElement>(
      '[data-interest-option="beta"] input[type="checkbox"]',
    )!
    beta.checked = true
    beta.dispatchEvent(new page.document.defaultView!.Event("change", { bubbles: true }))
    const feature = page.document.querySelector<HTMLTextAreaElement>("#wl-general-feature")!
    expect(feature.maxLength).toBe(280)
    expect(feature.hasAttribute("name")).toBe(false)
    expect(feature.required).toBe(false)
    await page.send()
    expect(page.signups).toEqual([
      { list: "general", email: "maria@example.com", interests: ["beta"], answers: {} },
    ])

    const filled = mount({ folder: "waitlist" })
    filled.type(filled.email, "maria@example.com")
    const filledBeta = filled.document.querySelector<HTMLInputElement>(
      '[data-interest-option="beta"] input[type="checkbox"]',
    )!
    filledBeta.checked = true
    filledBeta.dispatchEvent(new filled.document.defaultView!.Event("change", { bubbles: true }))
    const suggestion = filled.document.querySelector<HTMLTextAreaElement>("#wl-general-feature")!
    filled.type(suggestion, "  A shared family wallet  ")
    await filled.send()
    expect(filled.signups).toEqual([
      {
        list: "general",
        email: "maria@example.com",
        interests: ["beta"],
        answers: { beta: "A shared family wallet" },
      },
    ])
  })

  it("needs at least one interest on the general list", async () => {
    const page = mount({ folder: "waitlist" })
    page.type(page.email, "maria@example.com")
    await page.send()
    expect(page.joined()).toBe(false)
    expect(page.error("interests")).not.toBe("")
    expect(page.document.activeElement).toBe(
      page.document.querySelector('[data-interests] input[type="checkbox"]'),
    )
    expect(page.document.querySelector("[data-interests]")!.getAttribute("aria-invalid")).toBe(
      "true",
    )
    const box = page.document.querySelector<HTMLInputElement>("[data-interests] input")!
    box.checked = true
    box.dispatchEvent(new page.document.defaultView!.Event("change", { bubbles: true }))
    expect(page.error("interests")).toBe("")
    page.follow("app")
    await page.send()
    expect(page.signups).toEqual([
      {
        list: "general",
        email: "maria@example.com",
        interests: ["app"],
        answers: { app: "iphone" },
      },
    ])
    expect(page.joined()).toBe(true)
    expect(
      page.document.querySelectorAll('[data-interest-option="app"] input[name="follow-app"]'),
    ).toHaveLength(2)
  })

  it("asks only the selected required follow-ups and accepts an empty feature field", async () => {
    const page = mount({ folder: "waitlist" })
    page.type(page.email, "maria@example.com")
    for (const value of ["app", "beta"]) {
      const box = page.document.querySelector<HTMLInputElement>(
        `[data-interest-option="${value}"] input[type="checkbox"]`,
      )!
      box.checked = true
      box.dispatchEvent(new page.document.defaultView!.Event("change", { bubbles: true }))
    }
    await page.send()
    expect(page.joined()).toBe(false)
    const error = page.document.querySelector('[data-interest-option="app"] [data-error]')?.textContent
    expect(error).not.toBe("")

    page.follow("app")
    const phone = page.document.querySelector<HTMLInputElement>(
      '[data-interest-option="app"] input[value="android"]',
    )!
    phone.checked = true
    phone.dispatchEvent(new page.document.defaultView!.Event("change", { bubbles: true }))
    await page.send()
    expect(page.signups).toEqual([
      {
        list: "general",
        email: "maria@example.com",
        interests: ["app", "beta"],
        answers: { app: "android" },
      },
    ])
    expect(page.joined()).toBe(true)
  })

  it.each([
    [
      "waitlist",
      {
        list: "general",
        email: "maria@example.com",
        interests: ["app"],
        answers: { app: "iphone" },
      },
    ],
    ["mobile-app", { list: "app", email: "maria@example.com" }],
    ["beta", { list: "beta", email: "maria@example.com" }],
    ["card", { list: "card", email: "maria@example.com", region: "europe-central-asia" }],
  ])("on the %s page submits the sign-up and shows the joined state", async (folder, signup) => {
    const page = mount({ folder })
    page.type(page.email, "  maria@example.com ")
    if (page.region) page.type(page.region, "europe-central-asia")
    const general = page.document.querySelector<HTMLInputElement>(
      '[data-interests] input[value="app"]',
    )
    if (general) {
      general.checked = true
      general.dispatchEvent(new page.document.defaultView!.Event("change", { bubbles: true }))
      page.follow("app")
    }
    await page.send()
    expect(page.signups).toEqual([signup])
    expect(page.joined()).toBe(true)
    expect(page.document.body.dataset.state).toBe("joined")
    expect(page.document.activeElement).toBe(page.document.querySelector("[data-joined-title]"))
    const body = page.document.querySelector("[data-joined-body]")!.textContent!
    expect(body).toContain("maria@example.com")
    if (page.region) expect(body).toContain(page.region.selectedOptions[0].text)
    expect(page.remembered).toEqual(["maria@example.com"])
  })

  it("stays on the form and says so when the sign-up fails", async () => {
    const page = mount({ submit: async () => Promise.reject(new Error("offline")) })
    page.type(page.email, "maria@example.com")
    await page.send()
    expect(page.joined()).toBe(false)
    expect(page.error("form")).toBe("We couldn’t add you to the list. Nothing was saved.")
    expect(page.document.querySelector('button[type="submit"]')?.textContent).toBe("Try again")
    expect(page.remembered).toEqual([])
  })

  it("marks the email as invalid when the API returns 400", async () => {
    const page = mount({ submit: async () => Promise.reject(new InvalidEmailError()) })
    page.type(page.email, "maria@example.com")
    await page.send()
    expect(page.joined()).toBe(false)
    expect(page.error("email")).toBe("Enter an email address like you@example.com.")
    expect(page.email.getAttribute("aria-invalid")).toBe("true")
    expect(page.error("form")).toBe("")
    expect(page.document.activeElement).toBe(page.email)
  })

  it("sends one sign-up while the first is still pending", async () => {
    let finish!: () => void
    let sent = 0
    const page = mount({
      submit: () => {
        sent++
        return new Promise((done) => (finish = done))
      },
    })
    page.type(page.email, "maria@example.com")
    await page.send()
    await page.send()
    expect(sent).toBe(1)
    finish()
    await vi.runAllTimersAsync()
    expect(page.joined()).toBe(true)
  })

  it("fills in the email the visitor joined another list with", () => {
    expect(mount({ recalled: "maria@example.com" }).email.value).toBe("maria@example.com")
    expect(mount().email.value).toBe("")
  })

  it("keeps Card options hidden while the promotion is held", () => {
    const page = mount({ folder: "waitlist" })
    const card = page.document.querySelectorAll<HTMLElement>("[data-card-promo]")
    expect(card.length).toBeGreaterThan(0)
    for (const el of card) expect(el.hidden).toBe(true)
  })

  it("starts requested visible interests selected and editable without reading email from the URL", () => {
    const page = mount({
      folder: "waitlist",
      href: "https://zk.money/waitlist/?interest=beta%2Capp%2Ccard%2Cunknown&email=maria%40example.com&utm_campaign=investments",
    })
    const picked = Array.from(
      page.document.querySelectorAll<HTMLInputElement>(
        '[data-interest-option] input[type="checkbox"]:checked',
      ),
      (box) => box.value,
    )
    expect(picked).toEqual(["app", "beta"])
    expect(page.email.value).toBe("")
    const beta = page.document.querySelector<HTMLElement>('[data-interest-option="beta"]')!
    expect(beta.classList.contains("is-on")).toBe(true)
    expect(beta.querySelector<HTMLElement>("[data-follow]")?.inert).toBe(false)
    const hiddenCard = page.document.querySelector<HTMLInputElement>(
      '[data-interest-option="card"] input[type="checkbox"]',
    )!
    expect(hiddenCard.checked).toBe(false)
    expect(hiddenCard.closest<HTMLElement>("[data-interest-option]")?.hidden).toBe(true)

    const app = page.document.querySelector<HTMLInputElement>(
      '[data-interest-option="app"] input[type="checkbox"]',
    )!
    app.checked = false
    app.dispatchEvent(new page.document.defaultView!.Event("change", { bubbles: true }))
    expect(app.closest(".wl-option")?.classList.contains("is-on")).toBe(false)
  })
})
