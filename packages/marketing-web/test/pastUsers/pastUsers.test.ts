import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { fillCopy } from "../../src/fillCopy"
import { walletHref } from "../../src/metrics"
import { mountOffer } from "../../src/pastUsers/offer"
import { countUrl, type PaylinkCount, readCount, walletUrl } from "../../src/pastUsers/paylinks"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const html = fillCopy(readFileSync(join(root, "welcome-back/index.html"), "utf-8"))
const document = new JSDOM(html).window.document as unknown as Document

const UNAVAILABLE = { state: "unavailable" } as const

describe("readCount", () => {
  const COUNT_URL = "https://account.zk.money/domain/eligibility/links"
  const answering = (response: () => Response) => (async () => response()) as typeof fetch
  const body =
    (json: unknown, status = 200) =>
    () =>
      Response.json(json, { status })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    [
      "a count",
      body({ remaining: 412, total: 1000 }),
      { state: "left", remaining: 412, total: 1000 },
    ],
    [
      "a count with none claimed",
      body({ remaining: 1000, total: 1000 }),
      { state: "left", remaining: 1000, total: 1000 },
    ],
    [
      "a count with none left",
      body({ remaining: 0, total: 1000 }),
      { state: "claimed", total: 1000 },
    ],
    ["more left than the total", body({ remaining: 1001, total: 1000 }), UNAVAILABLE],
    ["a negative count", body({ remaining: -1, total: 1000 }), UNAVAILABLE],
    ["a fractional count", body({ remaining: 1.5, total: 1000 }), UNAVAILABLE],
    ["a count as a string", body({ remaining: "412", total: 1000 }), UNAVAILABLE],
    ["an empty supply", body({ remaining: 0, total: 0 }), { state: "claimed", total: 0 }],
    ["no remaining", body({ total: 1000 }), UNAVAILABLE],
    ["a null body", body(null), UNAVAILABLE],
    ["a string body", body("412"), UNAVAILABLE],
    ["another 2xx", body({ remaining: 7, total: 10 }, 203), UNAVAILABLE],
    ["a 503", body({ remaining: 7, total: 10 }, 503), UNAVAILABLE],
    ["a body that is not JSON", () => new Response("<html>"), UNAVAILABLE],
    [
      "a network error",
      () => {
        throw new TypeError("Failed to fetch")
      },
      UNAVAILABLE,
    ],
  ])("reads %s", async (_, response, state) => {
    expect(await readCount(COUNT_URL, answering(response))).toEqual(state)
  })

  it("reads a request that stalls past its deadline as unavailable", async () => {
    const deadline = new AbortController()
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal)
    // Settles only when its signal aborts.
    const stalled = ((_: unknown, init?: RequestInit) =>
      new Promise((_, reject) => {
        const signal = init?.signal
        signal?.addEventListener("abort", () => reject(signal.reason))
      })) as typeof fetch
    const count = readCount(COUNT_URL, stalled)
    deadline.abort(new DOMException("The operation timed out.", "TimeoutError"))
    expect(await count).toEqual(UNAVAILABLE)
  })
})

describe("tier hosts", () => {
  it.each([
    ["zk.money", "zk.money"],
    ["www.zk.money", "zk.money"],
    ["staging.zk.money", "staging.zk.money"],
    ["localhost", "zk.money"],
  ])("from %s reads the %s wallet and account service", (hostname, tier) => {
    expect(walletUrl(hostname)).toBe(`https://wallet.${tier}/?welcome-back`)
    expect(countUrl(hostname)).toBe(`https://account.${tier}/domain/eligibility/links`)
  })

  it("keeps the wallet's past-user check on the visit's tagged Verify link", () => {
    const href = walletHref(
      walletUrl("zk.money"),
      "https://zk.money/welcome-back/?utm_source=email",
      "",
    )
    const url = new URL(href)
    expect(url.origin + url.pathname).toBe("https://wallet.zk.money/")
    expect(url.searchParams.has("welcome-back")).toBe(true)
    expect(url.searchParams.get("utm_source")).toBe("email")
    expect(url.searchParams.get("via")).toBe("site")
  })
})

describe("page", () => {
  const button = document.querySelector<HTMLAnchorElement>("a.btn--primary")!

  it("sends the button to the prod wallet's past-user check before the script runs", () => {
    expect(document.querySelectorAll("a.btn--primary")).toHaveLength(1)
    expect(button.getAttribute("href")).toBe("https://wallet.zk.money/?welcome-back")
  })

  it("states what verifying stores before the button", () => {
    const notice = document.querySelector("[data-notice]")!
    expect(notice.compareDocumentPosition(button) & 4).toBe(4)
  })

  it("links only to this site and to the wallet", () => {
    for (const a of document.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href")!
      expect(href === "/" || href.startsWith("https://wallet.zk.money/"), href).toBe(true)
    }
  })

  it("shows the unavailable state without JavaScript", () => {
    const shown = Array.from(document.querySelectorAll<HTMLElement>("[data-when]"))
      .filter((el) => !el.hidden)
      .map((el) => el.dataset.when)
    expect(new Set(shown)).toEqual(new Set(["offer", "unavailable"]))
  })
})

describe("the offer", () => {
  const settle = () => new Promise((done) => setTimeout(done))
  const pending = () => new Promise<PaylinkCount>(() => undefined)
  const left = (remaining: number, total: number) => ({ state: "left", remaining, total } as const)

  /** Each count in turn, then the last again. */
  const reads =
    (...counts: (PaylinkCount | Promise<PaylinkCount>)[]) =>
    async () =>
      (counts.length > 1 ? counts.shift() : counts[0])!

  async function mount(read: () => Promise<PaylinkCount>) {
    const { window } = new JSDOM(html)
    const root = window.document.querySelector<HTMLElement>("[data-offer]")!
    const ticks: (() => void)[] = []
    let hidden = false
    const views: string[] = []
    const offer = mountOffer({
      root,
      read,
      every: (ms, run) => {
        expect(ms).toBe(30_000)
        ticks.push(run)
      },
      hidden: () => hidden,
      viewed: (state) => void views.push(state),
    })
    await settle()
    return {
      views,
      offer,
      shown: () =>
        new Set(
          Array.from(root.querySelectorAll<HTMLElement>("[data-when]"))
            .filter((el) => !el.hidden)
            .map((el) => el.dataset.when),
        ),
      field: (name: string) => root.querySelector<HTMLElement>(`[data-${name}]`)!,
      tick: async () => {
        ticks.forEach((run) => run())
        await settle()
      },
      setHidden: async (next: boolean) => {
        hidden = next
        window.document.dispatchEvent(new window.Event("visibilitychange"))
        await settle()
      },
    }
  }

  it.each([
    ["a pending read", pending(), ["offer"]],
    ["a count", left(300, 1200), ["offer", "count", "left"]],
    ["none left", { state: "claimed", total: 1200 } as const, ["claimed", "count"]],
    ["an empty supply", { state: "claimed", total: 0 } as const, ["claimed"]],
    ["an unavailable count", UNAVAILABLE, ["offer", "unavailable"]],
  ])("on %s shows its groups", async (_, count, groups) => {
    const page = await mount(reads(count))
    expect(page.shown()).toEqual(new Set(groups))
  })

  it.each([
    ["a count", left(300, 1200), "300", "75%", "900"],
    ["none left", { state: "claimed", total: 1200 } as const, "0", "100%", "1,200"],
  ])("on %s shows the numbers and the bar", async (_, count, remaining, bar, claimed) => {
    const page = await mount(reads(count))
    expect(page.field("remaining").textContent).toBe(remaining)
    expect(page.field("total").textContent).toContain("1,200")
    expect(page.field("bar").style.width).toBe(bar)
    expect(page.field("claimed").textContent).toContain(claimed)
  })

  it.each([
    ["a count", left(7, 10), ["offer", "unavailable"]],
    ["none left", { state: "claimed", total: 10 } as const, ["claimed", "count"]],
    ["an empty supply", { state: "claimed", total: 0 } as const, ["claimed"]],
  ])("on a failed read after %s shows its groups", async (_, count, groups) => {
    const page = await mount(reads(count, UNAVAILABLE))
    await page.tick()
    expect(page.shown()).toEqual(new Set(groups))
  })

  it.each([
    ["a pending read", pending(), [], "loading"],
    ["a count", left(300, 1200), ["left"], "left"],
    ["an empty supply", { state: "claimed", total: 0 } as const, ["claimed"], "claimed"],
    ["an unavailable count", UNAVAILABLE, ["unavailable"], "unavailable"],
  ])("on %s reports the view it shows", async (_, count, views, offer) => {
    const page = await mount(reads(count))
    expect(page.views).toEqual(views)
    expect(page.offer()).toBe(offer)
  })

  it("reports the view once, and later reads only change the state a click reports", async () => {
    const page = await mount(reads(left(1, 10), { state: "claimed", total: 10 }))
    await page.tick()
    expect(page.views).toEqual(["left"])
    expect(page.offer()).toBe("claimed")
  })

  it("reads the count again every 30 seconds", async () => {
    const page = await mount(reads(left(7, 10), left(6, 10)))
    await page.tick()
    expect(page.field("remaining").textContent).toBe("6")
  })

  it("skips reads while the tab is hidden and reads when it shows again", async () => {
    const page = await mount(reads(left(7, 10), left(6, 10)))
    await page.setHidden(true)
    await page.tick()
    expect(page.field("remaining").textContent).toBe("7")
    await page.setHidden(false)
    expect(page.field("remaining").textContent).toBe("6")
  })

  it("skips ticks while a read is pending and reads again once it settles", async () => {
    let settleRead!: (count: PaylinkCount) => void
    const stalled = new Promise<PaylinkCount>((done) => (settleRead = done))
    const page = await mount(reads(stalled, left(7, 10)))
    await page.tick()
    expect(page.shown()).toEqual(new Set(["offer"]))
    settleRead(UNAVAILABLE)
    await settle()
    expect(page.shown()).toEqual(new Set(["offer", "unavailable"]))
    await page.tick()
    expect(page.field("remaining").textContent).toBe("7")
  })
})
