import { savings } from "./savings.copy"

const YEAR_OPTIONS = [1, 5, 10, 30]
const DEFAULT_YEARS = 10
const RATE = Number.parseFloat(savings.rate) / 100

const usd = (v: number) =>
  "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** The balance after `months` of monthly deposits, compounding monthly to the yearly rate. */
export function balance(monthly: number, months: number) {
  const r = Math.expm1(Math.log1p(RATE) / 12)
  const g = (1 + r) ** months
  return r ? (monthly * (g - 1)) / r : monthly * months
}

/** The total counts up over 700ms when it first scrolls into view and whenever the amount or the
 * number of years changes. The bars grow in and follow the same numbers. */
export function mountSavings(root: HTMLElement, reduceMotion: boolean) {
  const field = root.querySelector<HTMLElement>("[data-savings-field]")
  const input = root.querySelector<HTMLInputElement>("[data-savings-monthly]")
  const total = root.querySelector<HTMLElement>("[data-savings-total]")
  const whole = root.querySelector<HTMLElement>("[data-savings-whole]")
  const cents = root.querySelector<HTMLElement>("[data-savings-cents]")
  const earned = root.querySelector<HTMLElement>("[data-savings-earned]")
  const announce = root.querySelector<HTMLElement>("[data-savings-announce]")
  const chart = root.querySelector<HTMLElement>("[data-savings-chart]")
  const yearsWrap = root.querySelector<HTMLElement>("[data-savings-years]")
  const yearsText = root.querySelector<HTMLElement>("[data-savings-years-text]")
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
    !yearsWrap ||
    !yearsText ||
    !result
  )
    return
  const bars = Array.from(chart.children) as HTMLElement[]
  const animate = !reduceMotion && "IntersectionObserver" in window
  let years = DEFAULT_YEARS
  let monthly = Number(input.value) || 0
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

  const endBalance = () => balance(monthly, years * 12)

  const paintBars = () => {
    const months = years * 12
    const end = endBalance()
    const scale = end || 1
    bars.forEach((bar, i) => {
      const m = (months * (i + 1)) / bars.length
      const put = monthly * m
      bar.style.setProperty("--add", (put / scale).toFixed(4))
      bar.style.setProperty("--earn", ((balance(monthly, m) - put) / scale).toFixed(4))
    })
    earned.textContent = "+" + usd(end - monthly * months)
    yearsText.textContent = `in ${years} ${years === 1 ? savings.yearOne : savings.yearMany},`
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

  const yearButtons: HTMLButtonElement[] = []
  YEAR_OPTIONS.forEach((option) => {
    const button = document.createElement("button")
    button.type = "button"
    button.className = "savings__year"
    button.textContent = `${option} ${option === 1 ? savings.yearOne : savings.yearMany}`
    button.setAttribute("aria-pressed", String(option === years))
    button.addEventListener("click", () => {
      years = option
      touched = true
      yearButtons.forEach((b, i) =>
        b.setAttribute("aria-pressed", String(YEAR_OPTIONS[i] === years)),
      )
      paint()
      announceSoon()
    })
    yearsWrap.append(button)
    yearButtons.push(button)
  })
  yearsWrap.closest(".savings__group")?.classList.add("savings__years-ready")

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

  paintBars()
  if (!animate) {
    shown = endBalance()
    paintTotal(shown)
    fit()
    return
  }

  // First view: the total counts up from zero and the bars grow, each as it scrolls into view.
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
