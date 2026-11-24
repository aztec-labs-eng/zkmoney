// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CardSource, Donation } from "../../src/xcard/cardSource"
import copy from "../../src/xcard/donateCard.copy"
import { donateUrl, formatDollars, MAX_DOLLARS } from "../../src/xcard/donateAmount"
import { mountDonateCard, REFRESH_MS } from "../../src/xcard/donateCard"
import { milestoneBetween } from "../../src/xcard/totalCounter"

const WALLET = "https://wallet-pr-7.preview.zk.money"
const CODE = "A3J5zWm2bE7pQx9vTt4kLw0"
const TERMS = "https://initiatives.thedao.fund/initiative/seal"
const DONATION: Donation = {
  link: { recipient: "0x000000000000000000000000000000000000dEaD", title: "SEAL", terms: TERMS },
  decimals: 6,
}
const usd = (dollars: number) => BigInt(dollars) * 1_000_000n

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

const settle = () => new Promise((done) => setTimeout(done))

function mount(
  options: { source?: Partial<CardSource>; amount?: number; reducedMotion?: boolean } = {},
) {
  const root = document.createElement("div")
  document.body.append(root)
  const ticks: (() => void)[] = []
  const frames: ((now: number) => void)[] = []
  const openTab = vi.fn(() => true)
  const source: CardSource = {
    donation: async () => DONATION,
    total: async () => ({ total: usd(12_480) + 990_000n, count: 214 }),
    ...options.source,
  }
  mountDonateCard({
    root,
    code: CODE,
    amount: options.amount,
    walletOrigin: WALLET,
    source: async () => source,
    openTab,
    every: (ms, run) => {
      expect(ms).toBe(REFRESH_MS)
      ticks.push(run)
    },
    reducedMotion: () => options.reducedMotion ?? true,
    frame: (step) => frames.push(step),
  })
  let clock = 0
  /** Runs animation frames until `ms` have passed. */
  const play = (ms: number, step = 100) => {
    for (const end = clock + ms; clock < end; ) {
      clock += step
      frames.splice(0).forEach((frame) => frame(clock))
    }
  }
  const tick = async () => {
    ticks.forEach((run) => run())
    await settle()
  }
  const donate = () => root.querySelector<HTMLAnchorElement>("a.donate")
  const text = (selector: string) => root.querySelector(selector)?.textContent
  const amount = () => root.querySelector(".amount")?.getAttribute("aria-label")
  const digits = () =>
    [...root.querySelectorAll<HTMLElement>(".amount .reel")].map((reel) =>
      Number(reel.dataset.digit),
    )
  return { root, tick, play, openTab, donate, text, amount, digits }
}

describe("the donation card", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("keeps the skeleton until the total lands, then shows it in whole dollars with the count", async () => {
    const total = deferred<{ total: bigint; count: number }>()
    const card = mount({ source: { total: () => total.promise } })
    await settle()
    expect(card.text(".donate.waiting")).toBe(copy.loading)
    expect(card.root.querySelector(".amount-skeleton")).not.toBeNull()
    expect(card.root.querySelector(".live")).toBeNull()
    total.resolve({ total: usd(12_480) + 990_000n, count: 214 })
    await settle()
    expect(card.amount()).toBe(formatDollars(12_480))
    expect(card.text(".count")).toBe(copy.donations(214))
    expect(card.text(".title")).toBe(copy.donateTo("SEAL"))
    expect(card.root.querySelector(".live")).not.toBeNull()
  })

  it("rolls the first total in on reels that land on its digits, with the count alongside", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const card = mount({ reducedMotion: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(card.amount()).toBe(formatDollars(12_480))
    expect(card.digits()).toEqual([1, 2, 4, 8, 0])
    expect(card.text(".count")).toBe(copy.donations(0))
    await vi.advanceTimersByTimeAsync(500)
    card.play(1_400)
    expect(card.text(".count")).toBe(copy.donations(214))
  })

  it("rolls a higher total forward, chips the difference and flips the count", async () => {
    const totals = [12_430, 12_480]
    const card = mount({
      reducedMotion: false,
      source: {
        total: async () => ({ total: usd(totals.shift() ?? 12_480), count: 2 - totals.length }),
      },
    })
    await settle()
    await card.tick()
    expect(card.digits()).toEqual([1, 2, 4, 8, 0])
    expect(card.text(".chip")).toBe(`+${formatDollars(50)}`)
    expect(card.text(".count")).toBe(copy.donations(2))
    expect(card.root.querySelector(".milestone")).toBeNull()
  })

  it("marks a round $1,000 passed, and only when one is", async () => {
    const totals = [12_980, 13_080, 13_090]
    const card = mount({
      source: { total: async () => ({ total: usd(totals.shift() ?? 13_090), count: 1 }) },
    })
    await settle()
    await card.tick()
    expect(card.text(".milestone")).toBe(copy.passed(formatDollars(13_000)))
    expect(milestoneBetween(12_980, 13_080)).toEqual({ dollars: 13_000, big: false })
    expect(milestoneBetween(9_990, 10_040)).toEqual({ dollars: 10_000, big: true })
    expect(milestoneBetween(13_080, 13_090)).toBeUndefined()
    expect(milestoneBetween(0, 999)).toBeUndefined()
  })

  it("never counts down: a lower read is ignored every time", async () => {
    const totals: [number, number][] = [
      [12_480, 3],
      [12_000, 3],
      [12_000, 3],
      [12_000, 3],
      [12_480, 2],
      [12_480, 2],
    ]
    const card = mount({
      source: {
        total: async () => {
          const [dollars, count] = totals.shift() ?? [12_480, 2]
          return { total: usd(dollars), count }
        },
      },
    })
    await settle()
    expect(card.amount()).toBe(formatDollars(12_480))
    for (let i = 0; i < 5; i++) {
      await card.tick()
      expect(card.amount()).toBe(formatDollars(12_480))
      expect(card.text(".count")).toBe(copy.donations(3))
    }
    expect(card.root.querySelector(".chip")).toBeNull()
  })

  it("with reduced motion, swaps the value, shows the chip and the milestone, and moves nothing", async () => {
    const totals = [12_980, 13_080]
    const card = mount({
      reducedMotion: true,
      source: { total: async () => ({ total: usd(totals.shift() ?? 13_080), count: 1 }) },
    })
    await settle()
    expect(card.amount()).toBe(formatDollars(12_980))
    expect(card.root.querySelector(".sweep.revealing")).toBeNull()
    await card.tick()
    expect(card.amount()).toBe(formatDollars(13_080))
    expect(card.text(".chip")).toBe(`+${formatDollars(100)}`)
    expect(card.text(".milestone")).toBe(copy.passed(formatDollars(13_000)))
    expect(card.root.querySelector(".ripple, .shimmer")).toBeNull()
  })

  it("donates the default preset, or the amount the link carries, on the configured wallet", async () => {
    const preset = mount()
    await settle()
    expect(preset.donate()?.href).toBe(donateUrl(WALLET, CODE, 50))
    expect(preset.donate()?.target).toBe("_blank")
    const linked = mount({ amount: 100 })
    await settle()
    expect(linked.donate()?.textContent).toBe(copy.donate(formatDollars(100)))
    const other = mount({ amount: 75 })
    await settle()
    expect(other.root.querySelector<HTMLInputElement>(".other-input")?.value).toBe("75")
    expect(other.donate()?.href).toBe(donateUrl(WALLET, CODE, 75))
  })

  it("caps Other at the public withdrawal limit and leaves the exact cap to the wallet", async () => {
    const card = mount()
    await settle()
    const other = [...card.root.querySelectorAll("button.pill")].find(
      (button) => button.textContent === copy.other,
    )
    other?.dispatchEvent(new MouseEvent("click"))
    const input = card.root.querySelector<HTMLInputElement>(".other-input")!
    expect(card.text(".donate.blocked")).toBe(copy.enterAmount)
    expect(card.text(".up-to")).toBe(copy.upTo(formatDollars(MAX_DOLLARS)))
    input.value = String(MAX_DOLLARS + 1)
    input.dispatchEvent(new Event("input"))
    expect(card.text(".donate.blocked")).toBe(copy.overMax(formatDollars(MAX_DOLLARS)))
    input.value = String(MAX_DOLLARS)
    input.dispatchEvent(new Event("input"))
    expect(card.donate()?.href).toBe(donateUrl(WALLET, CODE, MAX_DOLLARS))
  })

  it("opens zk.money with the amount, then says where to finish", async () => {
    const card = mount()
    await settle()
    card.donate()?.click()
    expect(card.openTab).toHaveBeenCalledWith(donateUrl(WALLET, CODE, 50))
    await settle()
    expect(card.text(".opened-title")).toBe(copy.openedTitle)
    expect(card.text(".opened-body")).toBe(copy.openedBody(formatDollars(50)))
    expect(card.donate()?.textContent).toBe(copy.openWallet)
    expect(card.donate()?.href).toBe(donateUrl(WALLET, CODE, 50))
  })

  it("links the donation's terms in a new tab, and only an https URL", async () => {
    const card = mount()
    await settle()
    const terms = card.root.querySelector<HTMLAnchorElement>("a.terms")
    expect(terms?.href).toBe(TERMS)
    expect(terms?.target).toBe("_blank")
    expect(terms?.rel).toBe("noopener noreferrer")
    for (const unsafe of ["javascript:alert(1)", "http://example.com", undefined]) {
      const other = mount({
        source: {
          donation: async () => ({ ...DONATION, link: { ...DONATION.link, terms: unsafe } }),
        },
      })
      await settle()
      expect(other.root.querySelector("a.terms")).toBeNull()
    }
  })

  it("shows a missing link without a Donate button, and finds it on a later read", async () => {
    let found: Donation | undefined
    const card = mount({ source: { donation: async () => found } })
    await settle()
    expect(card.text(".missing-title")).toBe(copy.missingTitle)
    expect(card.text(".title")).toBe(copy.brand)
    expect(card.root.querySelector(".donate")).toBeNull()
    found = DONATION
    await card.tick()
    expect(card.donate()).not.toBeNull()
  })

  it("says the link is unavailable when it cannot be read, and reads it again on the next tick", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    let fail = true
    const card = mount({
      source: {
        donation: async () => {
          if (fail) throw new Error("node down")
          return DONATION
        },
      },
    })
    await settle()
    expect(card.text(".title")).toBe(copy.brand)
    expect(card.text(".total .muted")).toBe(copy.totalUnavailable)
    expect(card.root.querySelector(".skeleton")).toBeNull()
    expect(card.root.querySelector(".donate")).toBeNull()
    fail = false
    await card.tick()
    expect(card.text(".title")).toBe(copy.donateTo("SEAL"))
    expect(card.amount()).toBe(formatDollars(12_480))
    expect(card.donate()).not.toBeNull()
  })

  it("reads nothing while the page is hidden, and reads again once it shows", async () => {
    let reads = 0
    const card = mount({
      source: {
        total: async () => {
          reads++
          return { total: usd(12_480), count: 1 }
        },
      },
    })
    await settle()
    expect(reads).toBe(1)
    vi.spyOn(document, "hidden", "get").mockReturnValue(true)
    await card.tick()
    expect(reads).toBe(1)
    vi.spyOn(document, "hidden", "get").mockReturnValue(false)
    document.dispatchEvent(new Event("visibilitychange"))
    await settle()
    expect(reads).toBe(2)
  })

  it("still offers Donate when the total cannot be read, and keeps the last total when a read fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    let fail = true
    const card = mount({
      source: {
        total: async () => {
          if (fail) throw new Error("rpc down")
          return { total: usd(60), count: 2 }
        },
      },
    })
    await settle()
    expect(card.text(".total .muted")).toBe(copy.totalUnavailable)
    expect(card.root.querySelector(".amount")).toBeNull()
    expect(card.donate()?.href).toBe(donateUrl(WALLET, CODE, 50))
    fail = false
    await card.tick()
    expect(card.amount()).toBe(formatDollars(60))
    fail = true
    await card.tick()
    expect(card.amount()).toBe(formatDollars(60))
    expect(card.text(".count")).toBe(copy.totalUnavailable)
    expect(card.root.querySelector(".live")).toBeNull()
  })
})
