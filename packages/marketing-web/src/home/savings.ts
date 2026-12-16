import { savings } from "./savings.copy"

/** The worked example starts from $1,000, so $100 a month for 10 years gives the design's total. */
const START = 1000
const YEARS = 10
const RATE = Number.parseFloat(savings.rate) / 100

const usd = (v: number) =>
  "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** The balance after `months` of monthly deposits, compounding monthly to the yearly rate. */
export function balance(monthly: number, months: number) {
  const r = Math.expm1(Math.log1p(RATE) / 12)
  const g = (1 + r) ** months
  return START * g + (r ? (monthly * (g - 1)) / r : monthly * months)
}

/** Recomputes the total, the earnings and the bars as the monthly amount changes. */
export function mountSavings(root: HTMLElement, reduceMotion: boolean) {
  const field = root.querySelector<HTMLElement>("[data-savings-field]")
  const input = root.querySelector<HTMLInputElement>("[data-savings-monthly]")
  const total = root.querySelector<HTMLElement>("[data-savings-total]")
  const whole = root.querySelector<HTMLElement>("[data-savings-whole]")
  const cents = root.querySelector<HTMLElement>("[data-savings-cents]")
  const earned = root.querySelector<HTMLElement>("[data-savings-earned]")
  const announce = root.querySelector<HTMLElement>("[data-savings-announce]")
  const chart = root.querySelector<HTMLElement>("[data-savings-chart]")
  const result = total?.parentElement
  if (!field || !input || !total || !whole || !cents || !earned || !announce || !chart || !result)
    return
  const bars = Array.from(chart.children) as HTMLElement[]
  const months = YEARS * 12
  let monthly = Number(input.value) || 0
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

  const paint = () => {
    const end = balance(monthly, months)
    bars.forEach((bar, i) => {
      const m = (months * (i + 1)) / bars.length
      const put = START + monthly * m
      bar.style.setProperty("--add", (put / end).toFixed(4))
      bar.style.setProperty("--earn", ((balance(monthly, m) - put) / end).toFixed(4))
    })
    earned.textContent = "+" + usd(end - START - monthly * months)
    cancelAnimationFrame(counting)
    paintTotal(end)
    fit()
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
    clearTimeout(announcing)
    announcing = window.setTimeout(() => {
      announce.textContent = result.textContent!.replace(/\s+/g, " ").trim()
    }, 600)
  })
  input.addEventListener("blur", () => {
    if (input.value === "") input.value = "0"
  })
  field.addEventListener("click", (e) => {
    if (e.target !== input) input.focus()
  })
  window.addEventListener("resize", fit)

  paint()
  if (reduceMotion || !("IntersectionObserver" in window)) return

  // First view: the total counts up and the bars grow in, each as it scrolls into view.
  const once = (el: Element, run: () => void) => {
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        io.disconnect()
        run()
      },
      { threshold: 0.5 },
    )
    io.observe(el)
  }
  root.classList.add("savings--idle")
  paintTotal(0)
  once(total, () => {
    if (touched) return
    const to = balance(monthly, months)
    const t0 = performance.now()
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 900)
      paintTotal(to * (1 - (1 - k) ** 3))
      if (k < 1) counting = requestAnimationFrame(step)
    }
    counting = requestAnimationFrame(step)
  })
  once(chart, () => root.classList.remove("savings--idle"))
}
