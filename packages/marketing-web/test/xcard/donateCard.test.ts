// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CardSource } from "../../src/xcard/cardSource"
import { MAX_DOLLARS } from "../../src/xcard/donateAmount"
import { mountDonateCard, REFRESH_MS } from "../../src/xcard/donateCard"

const WALLET = "https://wallet-pr-7.preview.zk.money"
const TERMS = "https://initiatives.thedao.fund/initiative/seal"
const LINK = {
  recipient: "0x000000000000000000000000000000000000dEaD",
  title: "SEAL",
  terms: TERMS,
} as const
const usd = (dollars: number) => BigInt(dollars) * 1_000_000n
/** The wallet's donate page for LINK on `dollars`. */
const donatePage = (dollars: number) =>
  `${WALLET}/d?to=${LINK.recipient}&title=SEAL&terms=https%3A%2F%2Finitiatives.thedao.fund%2Finitiative%2Fseal&amount=${dollars}`

const settle = () => new Promise((done) => setTimeout(done))

/** Each total in turn, then the last again. */
const reads =
  (...totals: [dollars: number, count: number][]) =>
  async () => {
    const [dollars, count] = (totals.length > 1 ? totals.shift() : totals[0])!
    return { total: usd(dollars), count }
  }

function mount(
  options: {
    source?: Partial<CardSource>
    amount?: number
    copyText?: (text: string) => Promise<boolean>
    inAppBrowser?: boolean
  } = {},
) {
  const root = document.createElement("div")
  document.body.append(root)
  const ticks: (() => void)[] = []
  const openTab = vi.fn(() => true)
  const source: CardSource = {
    decimals: 6,
    total: async () => ({ total: usd(12_480) + 990_000n, count: 214 }),
    ...options.source,
  }
  mountDonateCard({
    root,
    link: LINK,
    amount: options.amount,
    walletOrigin: WALLET,
    source: async () => source,
    openTab: options.inAppBrowser ? undefined : openTab,
    copyText: options.copyText,
    every: (ms, run) => {
      expect(ms).toBe(REFRESH_MS)
      ticks.push(run)
    },
    reducedMotion: () => true,
    frame: () => undefined,
  })
  const tick = async () => {
    ticks.forEach((run) => run())
    await settle()
  }
  const donate = () => root.querySelector<HTMLAnchorElement>("a.donate")
  const text = (selector: string) => root.querySelector(selector)?.textContent
  const amount = () => root.querySelector(".amount")?.getAttribute("aria-label")
  return { root, tick, openTab, donate, text, amount }
}

describe("the donation card", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("never counts down: a lower read is ignored every time", async () => {
    const card = mount({
      source: {
        total: reads([12_480, 3], [12_000, 3], [12_000, 3], [12_000, 3], [12_480, 2]),
      },
    })
    await settle()
    const count = card.text(".count")
    expect(card.amount()).toBe("$12,480")
    for (let i = 0; i < 5; i++) {
      await card.tick()
      expect(card.amount()).toBe("$12,480")
      expect(card.text(".count")).toBe(count)
    }
    expect(card.root.querySelector(".chip")).toBeNull()
  })

  it("donates the preset or the link's amount on the configured wallet, and nothing over the limit", async () => {
    const preset = mount()
    await settle()
    expect(preset.donate()?.href).toBe(donatePage(50))
    const card = mount({ amount: 75 })
    await settle()
    expect(card.donate()?.href).toBe(donatePage(75))
    const input = card.root.querySelector<HTMLInputElement>(".other-input")!
    input.value = String(MAX_DOLLARS + 1)
    input.dispatchEvent(new Event("input"))
    expect(card.donate()).toBeNull()
    input.value = String(MAX_DOLLARS)
    input.dispatchEvent(new Event("input"))
    card.donate()?.click()
    expect(card.openTab).toHaveBeenCalledWith(donatePage(MAX_DOLLARS))
  })

  it("in an app's own browser, Donate opens the wallet in place and stays on the card's page", async () => {
    const card = mount({ inAppBrowser: true })
    await settle()
    const donate = card.donate()!
    expect(donate.href).toBe(donatePage(50))
    expect(donate.target).toBe("_self")
    donate.addEventListener("click", (event) => event.preventDefault())
    donate.click()
    await settle()
    expect(card.donate()).toBe(donate)
  })

  it("framed by another site, copies the tapped amount's wallet link and opens nothing", async () => {
    const copyText = vi.fn(async () => true)
    const preset = mount({ copyText })
    await settle()
    expect(preset.donate()).toBeNull()
    preset.root.querySelector<HTMLButtonElement>(".pill:not(.selected)")!.click()
    await settle()
    expect(copyText).toHaveBeenCalledWith(donatePage(10))
    expect(preset.openTab).not.toHaveBeenCalled()
    copyText.mockResolvedValue(false)
    preset.root.querySelectorAll<HTMLButtonElement>(".pill")[2]!.click()
    await settle()
    expect(preset.root.querySelector<HTMLInputElement>(".copy-field")?.value).toBe(donatePage(100))
  })
})
