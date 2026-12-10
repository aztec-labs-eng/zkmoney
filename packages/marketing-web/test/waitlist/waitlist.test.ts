import { existsSync, readFileSync } from "node:fs"
import { dirname, join as joinPath, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { describe, expect, it, vi } from "vitest"
import { fillCopy } from "../../src/fillCopy"
import { mountJoinForm } from "../../src/waitlist/form"
import { join, joinUrl, type JoinResult, looksLikeEmail } from "../../src/waitlist/join"
import copy from "../../src/waitlist/waitlist.copy"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const html = fillCopy(readFileSync(joinPath(root, "waitlist/index.html"), "utf-8"))
const page = () => new JSDOM(html).window.document as unknown as Document

describe("joinUrl", () => {
  it.each([
    ["zk.money", "https://api.zk.money/v1/waitlist"],
    ["www.zk.money", "https://api.zk.money/v1/waitlist"],
    ["staging.zk.money", "https://api.staging.zk.money/v1/waitlist"],
    ["localhost", "https://api.staging.zk.money/v1/waitlist"],
    ["zk.money.example.com", "https://api.staging.zk.money/v1/waitlist"],
  ])("sends %s to %s", (hostname, url) => {
    expect(joinUrl(hostname)).toBe(url)
  })
})

describe("looksLikeEmail", () => {
  it.each(["ada@example.com", "ada.lovelace+zk@mail.example.co.uk"])("accepts %s", (email) => {
    expect(looksLikeEmail(email)).toBe(true)
  })

  it.each(["", "ada", "ada@", "ada@example", "ada @example.com", `${"a".repeat(250)}@x.co`])(
    "refuses %j",
    (email) => {
      expect(looksLikeEmail(email)).toBe(false)
    },
  )
})

describe("join", () => {
  const URL = "https://api.zk.money/v1/waitlist"
  const BODY = { email: "ada@example.com", source: "x-post", website: "" }
  const answering = (response: () => Response) => vi.fn(async () => response()) as typeof fetch

  it("posts the body as CORS-simple text without credentials", async () => {
    const fetchImpl = answering(() => new Response(null, { status: 204 }))
    await join(URL, BODY, fetchImpl)
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit]
    expect(url).toBe(URL)
    expect(init.method).toBe("POST")
    expect(init.credentials).toBe("omit")
    expect(init.headers).toEqual({ "content-type": "text/plain" })
    expect(JSON.parse(init.body as string)).toEqual(BODY)
  })

  it.each<[string, () => Response, JoinResult]>([
    ["a 204", () => new Response(null, { status: 204 }), "joined"],
    ["a 200", () => new Response("{}"), "joined"],
    ["a 400", () => Response.json({ error: "invalid email" }, { status: 400 }), "invalid"],
    ["a 429", () => Response.json({}, { status: 429 }), "failed"],
    ["a 503", () => Response.json({}, { status: 503 }), "failed"],
    [
      "a network error",
      () => {
        throw new TypeError("Failed to fetch")
      },
      "failed",
    ],
  ])("reads %s as %s", async (_, response, result) => {
    expect(await join(URL, BODY, answering(response))).toBe(result)
  })
})

describe("the join form", () => {
  function mount(submit: (email: string, website: string) => Promise<JoinResult>) {
    const document = page()
    const form = document.querySelector<HTMLFormElement>("[data-join]")!
    const joined = document.querySelector<HTMLElement>("[data-joined]")!
    const closing = document.querySelector<HTMLElement>("[data-join-closing]")!
    const spy = vi.fn(submit)
    mountJoinForm({ form, joined, closing, submit: spy })
    const email = form.querySelector<HTMLInputElement>('input[name="email"]')!
    const button = form.querySelector<HTMLButtonElement>("[data-join-button]")!
    const error = form.querySelector<HTMLElement>("[data-join-error]")!
    const note = form.querySelector<HTMLElement>("[data-join-note]")!
    const trap = form.querySelector<HTMLInputElement>('input[name="website"]')!
    const send = async (value: string) => {
      email.value = value
      form.dispatchEvent(new document.defaultView!.Event("submit", { cancelable: true }))
      await new Promise((r) => setTimeout(r, 0))
    }
    return { form, joined, closing, email, button, error, note, trap, spy, send }
  }

  it("stays disabled until its script runs", () => {
    const fields = page().querySelector<HTMLFieldSetElement>("[data-join-fields]")!
    expect(fields.disabled).toBe(true)
    const { form } = mount(async () => "joined")
    expect(form.querySelector<HTMLFieldSetElement>("[data-join-fields]")!.disabled).toBe(false)
  })

  it("sends a trimmed email and swaps the form for the joined message", async () => {
    const { form, joined, closing, spy, send } = mount(async () => "joined")
    await send("  ada@example.com ")
    expect(spy).toHaveBeenCalledExactlyOnceWith("ada@example.com", "")
    expect(form.hidden).toBe(true)
    expect(closing.hidden).toBe(true)
    expect(joined.hidden).toBe(false)
  })

  it("passes a filled hidden field on, for the API to drop", async () => {
    const { trap, spy, send } = mount(async () => "joined")
    trap.value = "https://spam.example"
    await send("bot@example.com")
    expect(spy).toHaveBeenCalledExactlyOnceWith("bot@example.com", "https://spam.example")
  })

  it("refuses an incomplete email without sending it", async () => {
    const { email, error, spy, send } = mount(async () => "joined")
    await send("ada@")
    expect(spy).not.toHaveBeenCalled()
    expect(error.textContent).toBe(copy.form.invalid)
    expect(email.getAttribute("aria-invalid")).toBe("true")
  })

  it.each<[JoinResult, string, string]>([
    ["failed", copy.form.failed, "false"],
    ["invalid", copy.form.invalid, "true"],
  ])(
    "keeps the form after a %s join and lets the person try again",
    async (result, message, invalid) => {
      const { form, joined, closing, email, button, error, note, send } = mount(async () => result)
      await send("ada@example.com")
      expect(form.hidden).toBe(false)
      expect(closing.hidden).toBe(false)
      expect(joined.hidden).toBe(true)
      expect(error.textContent).toBe(message)
      expect(note.hidden).toBe(true)
      expect(email.getAttribute("aria-invalid")).toBe(invalid)
      expect(button.disabled).toBe(false)
      expect(button.textContent).toBe(copy.form.join)
    },
  )

  it("clears the error once the person edits the email", async () => {
    const { email, error, note, send } = mount(async () => "invalid")
    await send("ada@example.com")
    email.dispatchEvent(new email.ownerDocument.defaultView!.Event("input"))
    expect(error.textContent).toBe("")
    expect(note.hidden).toBe(false)
    expect(email.getAttribute("aria-invalid")).toBe("false")
  })

  it("sends once while a join is still answering", async () => {
    let answer: (result: JoinResult) => void = () => {}
    const { button, spy, send } = mount(() => new Promise((r) => (answer = r)))
    await send("ada@example.com")
    expect(button.disabled).toBe(true)
    expect(button.textContent).toBe(copy.form.joining)
    await send("ada@example.com")
    expect(spy).toHaveBeenCalledOnce()
    answer("joined")
  })
})

describe("the page", () => {
  const document = page()

  it("labels the email field in sight and asks the browser for an email", () => {
    const email = document.querySelector<HTMLInputElement>('input[name="email"]')!
    const label = document.querySelector(`label[for="${email.id}"]`)!
    expect(label.textContent).toBe(copy.form.label)
    expect(label.classList.contains("sr-only")).toBe(false)
    expect(email.type).toBe("email")
    expect(email.getAttribute("autocomplete")).toBe("email")
    expect(email.required).toBe(true)
  })

  it("keeps the hidden field out of reach of people and screen readers", () => {
    const trap = document.querySelector<HTMLInputElement>('input[name="website"]')!
    expect(trap.closest('[aria-hidden="true"]')).not.toBeNull()
    expect(trap.tabIndex).toBe(-1)
  })

  it("sends every Join waitlist link to the form", () => {
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>("a.btn--primary"))
    expect(links.length).toBeGreaterThan(0)
    for (const a of links) expect(a.getAttribute("href")).toBe("#join")
    expect(document.getElementById("join")?.querySelector("[data-join]")).not.toBeNull()
  })

  it("only leaves for zk.money hosts, over https", () => {
    for (const a of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      const href = a.getAttribute("href")!
      if (!/^[a-z]+:/i.test(href)) continue
      expect(new URL(href).protocol, href).toBe("https:")
      expect(new URL(href).hostname, href).toMatch(/(^|\.)zk\.money$/)
    }
  })

  it("references only files that ship in public/", () => {
    const paths = [
      ...Array.from(document.querySelectorAll("img[src]")).map((el) => el.getAttribute("src")!),
      ...Array.from(document.querySelectorAll('link[rel~="icon"], link[rel="preload"]')).map(
        (el) => el.getAttribute("href")!,
      ),
    ]
    for (const path of paths) expect(existsSync(joinPath(root, "public", path)), path).toBe(true)
  })

  it("describes every phone screen to screen readers", () => {
    const screens = Array.from(document.querySelectorAll<HTMLImageElement>(".wl-phones img"))
    expect(screens).toHaveLength(3)
    for (const img of screens) expect(img.alt, img.src).not.toBe("")
  })

  it("has one h1 and canonical metadata for /waitlist/", () => {
    expect(document.querySelectorAll("h1")).toHaveLength(1)
    expect(document.querySelector("link[rel=canonical]")?.getAttribute("href")).toBe(
      "https://zk.money/waitlist/",
    )
    expect(document.querySelector('meta[property="og:title"]')?.getAttribute("content")).toBe(
      document.title,
    )
  })

  it("keeps to the copy rules: no funds, no exclamation marks, no em dashes", () => {
    const text = document.body.textContent ?? ""
    expect(text).not.toMatch(/\bfunds?\b/i)
    expect(text).not.toMatch(/!/)
    expect(text).not.toMatch(/—/)
  })
})
