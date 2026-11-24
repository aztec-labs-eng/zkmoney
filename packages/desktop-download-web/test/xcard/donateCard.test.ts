// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CardSource, Donation } from "../../src/xcard/cardSource"
import copy from "../../src/xcard/donateCard.copy"
import { donateUrl, formatDollars, MAX_DOLLARS, parseDollars } from "../../src/xcard/donateAmount"
import { mountDonateCard, REFRESH_MS } from "../../src/xcard/donateCard"

const WALLET = "https://wallet-pr-7.preview.zk.money"
const CODE = "A3J5zWm2bE7pQx9vTt4kLw0"
const TERMS = "https://initiatives.thedao.fund/initiative/seal"
const DONATION: Donation = {
  link: { recipient: "0x000000000000000000000000000000000000dEaD", title: "SEAL", terms: TERMS },
  decimals: 6,
}
const usd = (dollars: number) => BigInt(dollars) * 1_000_000n

const settle = () =>
  vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(0) : new Promise((done) => setTimeout(done))

/** Each total in turn, then the last again. */
const reads =
  (...totals: [dollars: number, count: number][]) =>
  async () => {
    const [dollars, count] = (totals.length > 1 ? totals.shift() : totals[0])!
    return { total: usd(dollars), count }
  }

/** A read that returns `value`, and throws while `down` holds. */
function outage<T>(value: T) {
  const state = {
    down: true,
    value,
    read: async () => {
      if (state.down) throw new Error("down")
      return state.value
    },
  }
  vi.spyOn(console, "warn").mockImplementation(() => undefined)
  return state
}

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
  const play = (ms: number) => {
    for (const end = clock + ms; clock < end; ) {
      clock += 100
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
    let land!: (total: { total: bigint; count: number }) => void
    const card = mount({ source: { total: () => new Promise((done) => (land = done)) } })
    await settle()
    expect(card.text(".donate.waiting")).toBe(copy.loading)
    expect(card.root.querySelector(".amount-skeleton")).not.toBeNull()
    expect(card.root.querySelector(".live")).toBeNull()
    land({ total: usd(12_480) + 990_000n, count: 214 })
    await settle()
    expect(card.amount()).toBe(formatDollars(12_480))
    expect(card.text(".count")).toBe(copy.donations(214))
    expect(card.text(".title")).toBe(copy.donateTo("SEAL"))
    expect(card.root.querySelector(".live")).not.toBeNull()
  })

  it("rolls the first total in on reels with the count ticking up, then a higher one forward with a burst and the difference", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const card = mount({
      reducedMotion: false,
      source: { total: reads([12_430, 213], [12_480, 214]) },
    })
    await settle()
    expect(card.digits()).toEqual([1, 2, 4, 3, 0])
    expect(card.text(".count")).toBe(copy.donations(0))
    await vi.advanceTimersByTimeAsync(500)
    card.play(1_400)
    expect(card.text(".count")).toBe(copy.donations(213))
    await card.tick()
    expect(card.digits()).toEqual([1, 2, 4, 8, 0])
    expect(card.text(".chip")).toBe(`+${formatDollars(50)}`)
    expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledWith("2d")
    expect(card.text(".count")).toBe(copy.donations(214))
    expect(card.root.querySelector(".milestone")).toBeNull()
  })

  it("never counts down: a lower read is ignored every time", async () => {
    const card = mount({
      source: {
        total: reads([12_480, 3], [12_000, 3], [12_000, 3], [12_000, 3], [12_480, 2]),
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

  it("with reduced motion, swaps the value, shows the difference and the milestone, and moves nothing", async () => {
    const card = mount({ source: { total: reads([12_980, 1], [13_080, 1]) } })
    await settle()
    expect(card.amount()).toBe(formatDollars(12_980))
    expect(card.root.querySelector(".sweep.revealing")).toBeNull()
    await card.tick()
    expect(card.amount()).toBe(formatDollars(13_080))
    expect(card.text(".chip")).toBe(`+${formatDollars(100)}`)
    expect(card.text(".milestone")).toBe(copy.passed(formatDollars(13_000)))
    expect(card.root.querySelector(".ripple, .shimmer")).toBeNull()
  })

  it("donates the default preset, or the whole-dollar amount the link carries, on the configured wallet, beside the terms", async () => {
    const preset = mount()
    await settle()
    expect(preset.donate()?.href).toBe(donateUrl(WALLET, CODE, 50))
    const terms = preset.root.querySelector<HTMLAnchorElement>("a.terms")
    expect([terms?.href, terms?.target, terms?.rel]).toEqual([
      TERMS,
      "_blank",
      "noopener noreferrer",
    ])
    const linked = mount({ amount: 100 })
    await settle()
    expect(linked.donate()?.textContent).toBe(copy.donate(formatDollars(100)))
    const other = mount({ amount: 75 })
    await settle()
    expect(other.root.querySelector<HTMLInputElement>(".other-input")?.value).toBe("75")
    expect(other.donate()?.href).toBe(donateUrl(WALLET, CODE, 75))
    expect(parseDollars("50")).toBe(50)
    for (const text of ["", "0", "-5", "5.5", "1e3", "1234567890", null]) {
      expect(parseDollars(text)).toBeUndefined()
    }
  })

  it("caps Other at the public withdrawal limit, opens zk.money with the amount, then says where to finish", async () => {
    const card = mount()
    await settle()
    const other = [...card.root.querySelectorAll("button.pill")].at(-1)
    other?.dispatchEvent(new MouseEvent("click"))
    const input = card.root.querySelector<HTMLInputElement>(".other-input")!
    expect(card.text(".donate.blocked")).toBe(copy.enterAmount)
    expect(card.text(".up-to")).toBe(copy.upTo(formatDollars(MAX_DOLLARS)))
    input.value = String(MAX_DOLLARS + 1)
    input.dispatchEvent(new Event("input"))
    expect(card.text(".donate.blocked")).toBe(copy.overMax(formatDollars(MAX_DOLLARS)))
    input.value = String(MAX_DOLLARS)
    input.dispatchEvent(new Event("input"))
    card.donate()?.click()
    expect(card.openTab).toHaveBeenCalledWith(donateUrl(WALLET, CODE, MAX_DOLLARS))
    await settle()
    expect(card.text(".opened-body")).toBe(copy.openedBody(formatDollars(MAX_DOLLARS)))
    expect(card.donate()?.textContent).toBe(copy.openWallet)
    expect(card.donate()?.href).toBe(donateUrl(WALLET, CODE, MAX_DOLLARS))
  })

  it("links the donation's terms only when they are an https URL", async () => {
    for (const unsafe of ["javascript:alert(1)", "http://example.com", undefined]) {
      const link = { ...DONATION.link, terms: unsafe }
      const other = mount({ source: { donation: async () => ({ ...DONATION, link }) } })
      await settle()
      expect(other.root.querySelector("a.terms")).toBeNull()
    }
  })

  it("reads the link again while it cannot be read or is not found, and shows it once found", async () => {
    const node = outage<Donation | undefined>(undefined)
    const card = mount({ source: { donation: node.read } })
    await settle()
    expect(card.text(".title")).toBe(copy.brand)
    expect(card.text(".total .muted")).toBe(copy.totalUnavailable)
    expect(card.root.querySelector(".skeleton, .donate")).toBeNull()
    node.down = false
    await card.tick()
    expect(card.text(".missing-title")).toBe(copy.missingTitle)
    expect(card.root.querySelector(".donate")).toBeNull()
    node.value = DONATION
    await card.tick()
    expect(card.text(".title")).toBe(copy.donateTo("SEAL"))
    expect(card.amount()).toBe(formatDollars(12_480))
    expect(card.donate()).not.toBeNull()
  })

  it("reads nothing while the page is hidden, and reads again once it shows", async () => {
    const total = vi.fn(reads([12_480, 1]))
    const card = mount({ source: { total } })
    await settle()
    vi.spyOn(document, "hidden", "get").mockReturnValue(true)
    await card.tick()
    expect(total).toHaveBeenCalledTimes(1)
    vi.spyOn(document, "hidden", "get").mockReturnValue(false)
    document.dispatchEvent(new Event("visibilitychange"))
    await settle()
    expect(total).toHaveBeenCalledTimes(2)
  })

  it("still offers Donate when the total cannot be read, and keeps the last total when a read fails", async () => {
    const rpc = outage({ total: usd(60), count: 2 })
    const card = mount({ source: { total: rpc.read } })
    await settle()
    expect(card.text(".total .muted")).toBe(copy.totalUnavailable)
    expect(card.root.querySelector(".amount")).toBeNull()
    expect(card.donate()?.href).toBe(donateUrl(WALLET, CODE, 50))
    rpc.down = false
    await card.tick()
    expect(card.amount()).toBe(formatDollars(60))
    rpc.down = true
    await card.tick()
    expect(card.amount()).toBe(formatDollars(60))
    expect(card.text(".count")).toBe(copy.totalUnavailable)
    expect(card.root.querySelector(".live")).toBeNull()
  })
})
