import { savings } from "./savings.copy"

const YEARS = 10

const usd = (v: number) =>
  "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const monthlyRate = (rate: bigint) => Math.expm1(Math.log1p(Number(rate) / 1e18) / 12)

/** The balance after `months` of monthly deposits at the current yearly rate, compounded monthly. */
export function balance(monthly: number, months: number, rate = 0n) {
  if (rate <= 0n) return monthly * months
  const r = monthlyRate(rate)
  const g = (1 + r) ** months
  return (monthly * (g - 1)) / r
}

/** Formats a `RATE_SCALE` yearly rate the way the wallet does: `5.5%`. */
export function apyPercent(rate: bigint) {
  const tenths = (rate + 10n ** 15n / 2n) / 10n ** 15n
  return `${tenths / 10n}.${tenths % 10n}%`
}

type RateRead = typeof import("./savingsRate").readSavingsRate

/** The total counts up over 700ms when it first scrolls into view and whenever the amount changes.
 * The bars grow in and follow the same numbers. */
export function mountSavings(root: HTMLElement, reduceMotion: boolean, rateRead?: RateRead) {
  const field = root.querySelector<HTMLElement>("[data-savings-field]")
  const input = root.querySelector<HTMLInputElement>("[data-savings-monthly]")
  const total = root.querySelector<HTMLElement>("[data-savings-total]")
  const whole = root.querySelector<HTMLElement>("[data-savings-whole]")
  const cents = root.querySelector<HTMLElement>("[data-savings-cents]")
  const earned = root.querySelector<HTMLElement>("[data-savings-earned]")
  const announce = root.querySelector<HTMLElement>("[data-savings-announce]")
  const chart = root.querySelector<HTMLElement>("[data-savings-chart]")
  const yearsText = root.querySelector<HTMLElement>("[data-savings-years-text]")
  const rateGroup = root.querySelector<HTMLElement>("[data-savings-rate-group]")
  const rateValue = root.querySelector<HTMLElement>("[data-savings-rate]")
  const growth = root.querySelector<HTMLElement>("[data-savings-growth]")
  const earnKey = root.querySelector<HTMLElement>("[data-savings-earn-key]")
  const result = total?.parentElement
  if (
    !field ||
    !input ||
    !total ||
    !whole ||
    !cents ||
    !earned ||
    !announce ||
    !chart ||
    !yearsText ||
    !rateGroup ||
    !rateValue ||
    !growth ||
    !earnKey ||
    !result
  )
    return
  // Without JavaScript the example stays fixed. The mounted control is the live one.
  input.readOnly = false
  const bars = Array.from(chart.children) as HTMLElement[]
  const animate = !reduceMotion && "IntersectionObserver" in window
  const years = YEARS
  let monthly = Number(input.value) || 0
  let rate: bigint | undefined
  let shown = 0
  let counting = 0
  let announcing = 0
  let touched = false

  const paintTotal = (v: number) => {
    const [w, c] = usd(v).split(".")
    whole.textContent = w
    cents.textContent = "." + c
  }

  // A long total shrinks to fit its column instead of overflowing it.
  const fit = () => {
    total.style.removeProperty("--fit")
    const over = total.scrollWidth / total.clientWidth
    if (over > 1) total.style.setProperty("--fit", (1 / over).toFixed(3))
  }

  const endBalance = () => balance(monthly, years * 12, rate)

  const paintBars = () => {
    const months = years * 12
    const end = endBalance()
    const scale = end || 1
    bars.forEach((bar, i) => {
      const m = (months * (i + 1)) / bars.length
      const put = monthly * m
      bar.style.setProperty("--add", (put / scale).toFixed(4))
      bar.style.setProperty(
        "--earn",
        (rate === undefined ? 0 : (balance(monthly, m, rate) - put) / scale).toFixed(4),
      )
    })
    earned.textContent = "+" + usd(rate === undefined ? 0 : end - monthly * months)
    yearsText.textContent = `in ${years} ${savings.yearMany},`
  }

  const countTo = (to: number) => {
    cancelAnimationFrame(counting)
    const from = shown
    const t0 = performance.now()
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 700)
      shown = from + (to - from) * (1 - (1 - k) ** 3)
      paintTotal(shown)
      fit()
      if (k < 1) counting = requestAnimationFrame(step)
      else shown = to
    }
    counting = requestAnimationFrame(step)
  }

  const paint = () => {
    paintBars()
    if (!animate) {
      cancelAnimationFrame(counting)
      shown = endBalance()
      paintTotal(shown)
      fit()
      return
    }
    countTo(endBalance())
  }

  const announceSoon = () => {
    clearTimeout(announcing)
    announcing = window.setTimeout(() => {
      announce.textContent = result.textContent!.replace(/\s+/g, " ").trim()
    }, 600)
  }

  const showRate = (next: bigint) => {
    rate = next
    rateValue.textContent = apyPercent(next)
    rateGroup.hidden = false
    growth.hidden = false
    earnKey.hidden = false
    paint()
    announceSoon()
  }

  const showWithoutRate = () => {
    rate = undefined
    rateGroup.hidden = true
    growth.hidden = true
    earnKey.hidden = true
    paint()
  }

  input.addEventListener("input", () => {
    const digits = input.value
      .replace(/\D/g, "")
      .replace(/^0+(?=\d)/, "")
      .slice(0, input.maxLength)
    if (digits !== input.value) input.value = digits
    monthly = Number(digits) || 0
    touched = true
    paint()
    announceSoon()
  })
  input.addEventListener("blur", () => {
    if (input.value === "") input.value = "0"
  })
  field.addEventListener("click", (e) => {
    if (e.target !== input) input.focus()
  })
  window.addEventListener("resize", fit)

  // No rate until the live read lands: the projection stays a plain sum of deposits and no stale
  // percentage or earnings is shown. A failed read leaves it that way.
  showWithoutRate()
  const read =
    rateRead ??
    ((hostname: string) => import("./savingsRate").then((m) => m.readSavingsRate(hostname)))
  const readRate = () =>
    void read(window.location.hostname)
      .then((rate) => {
        if (rate !== undefined && rate > 0n) showRate(rate)
        else showWithoutRate()
      })
      .catch(() => showWithoutRate())
  // The read loads viem and calls the chain, so it waits until the section is a screen away.
  if ("IntersectionObserver" in window) {
    const near = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        near.disconnect()
        readRate()
      },
      { rootMargin: "100% 0px" },
    )
    near.observe(root)
  } else readRate()

  if (!animate) {
    shown = endBalance()
    paintTotal(shown)
    fit()
    return
  }

  // First view: the total counts up from zero and the bars grow, each as it scrolls into view.
  // A chart can enter with most of it below the fold, so start as soon as it is five percent visible.
  const once = (el: Element, run: () => void) => {
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        io.disconnect()
        run()
      },
      { threshold: 0.05 },
    )
    io.observe(el)
  }
  root.classList.add("savings--idle")
  paintTotal(0)
  once(total, () => {
    if (touched) {
      shown = endBalance()
      paintTotal(shown)
      fit()
      return
    }
    countTo(endBalance())
  })
  once(chart, () => root.classList.remove("savings--idle"))
}
