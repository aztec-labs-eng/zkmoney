/**
 * The donation card X shows as a Player Card: the total a link has raised, read again every 10 s
 * while the page is visible, and a Donate button that opens zk.money in a new tab, where the donor's passkey confirms it. No
 * wallet, no PXE and no passkey run here. The card reveals itself when X starts it, rolls the total
 * in, and celebrates each new donation and each round $1,000 it passes.
 */
import copy from "./donateCard.copy"
import {
  brighten,
  chip,
  fade,
  flip,
  particleLayer,
  ripple,
  rollIn,
  rollUp,
  setReels,
  shimmer,
  spring,
} from "./cardMotion"
import {
  DEFAULT_PRESET,
  donateUrl,
  formatDollars,
  httpsUrl,
  MAX_DOLLARS,
  parseDollars,
  PRESETS,
  wholeDollars,
} from "./donateAmount"
import type { CardSource, Donation } from "./cardSource"
import { totalCounter, type Shown, type TotalMove } from "./totalCounter"

export const REFRESH_MS = 10_000
/** How long the reveal waits before rolling a total that is already there. */
const REVEAL_MS = 450
const MILESTONE_MS = 2_500

type Choice = { kind: "preset"; dollars: number } | { kind: "other"; text: string }

interface CardState {
  donation?: Donation
  /** The link is not on chain, or not yet. */
  missing: boolean
  /** The last read of the link failed, so whether it exists is unknown. */
  lookupUnavailable: boolean
  /** The last read of the total succeeded. */
  live: boolean
  /** A read of the total failed before any succeeded. */
  unavailable: boolean
  choice: Choice
  /** The amount sent to zk.money, once Donate opened it. */
  opened?: number
}

export interface DonateCardOptions {
  root: HTMLElement
  /** The short link's code, as it appears in /d/<code>. */
  code: string
  /** `?amount=`, in whole dollars. */
  amount?: number
  /** The wallet that confirms the donation. */
  walletOrigin: string
  source: () => Promise<CardSource>
  /** Opens a URL in a new tab; false when the browser refused, so the link's own target opens it. */
  openTab: (url: string) => boolean
  every: (ms: number, run: () => void) => void
  reducedMotion: () => boolean
  frame: (step: (now: number) => void) => void
  refreshMs?: number
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  node.append(...children)
  return node
}

function svg(markup: string): Element {
  const holder = document.createElement("div")
  holder.innerHTML = markup
  return holder.firstElementChild as Element
}

const SHIELD = `<svg class="badge" width="44" height="44" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="10" fill="#0F3D91"/><path d="M20 8l10 4v7c0 6.5-4.3 11.2-10 13-5.7-1.8-10-6.5-10-13v-7l10-4Z" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linejoin="round"/><path d="M15.5 20l3 3 6-6" fill="none" stroke="#7FD4FF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
const LOCK = `<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V8a5 5 0 0 1 10 0v3" fill="none" stroke="#8B8FA8" stroke-width="2"/><rect x="5" y="11" width="14" height="10" rx="2" fill="#8B8FA8"/></svg>`
const CLOSE = `<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="#BFC2D7" stroke-width="2.4" stroke-linecap="round"/></svg>`

export function mountDonateCard(options: DonateCardOptions): void {
  const { root, code, walletOrigin } = options
  const initial = options.amount
  const state: CardState = {
    missing: false,
    lookupUnavailable: false,
    live: false,
    unavailable: false,
    choice:
      initial === undefined || (PRESETS as readonly number[]).includes(initial)
        ? { kind: "preset", dollars: initial ?? DEFAULT_PRESET }
        : { kind: "other", text: String(initial) },
  }
  let source: CardSource | undefined
  let reading = false
  const counter = totalCounter()
  const still = options.reducedMotion
  const mountedAt = performance.now()

  // The parts that persist, so the reveal and the reels are never restarted by a re-render.
  const sweep = el("div", still() ? "sweep" : "sweep revealing")
  const flash = el("div", "flash")
  const title = el("div", "title")
  const live = el("div", "live", el("span", "live-dot"), copy.live)
  const header = el(
    "div",
    "top",
    el(
      "div",
      "identity",
      svg(SHIELD),
      el("div", "names", title, el("div", "subtitle", copy.subtitle)),
    ),
  )
  const totals = el("div", "total")
  let actions = el("div", "actions")
  const card = el("main", "card", sweep, flash, header, totals, actions)
  if (!still()) header.querySelector(".badge")?.classList.add("popping")
  root.replaceChildren(card)

  // The total's own parts, built once it has a value.
  let amount: HTMLElement | undefined
  let amountRow: HTMLElement | undefined
  let countLine: HTMLElement | undefined
  let particles: ReturnType<typeof particleLayer> | undefined

  const countText = (count: number) => (state.live ? copy.donations(count) : copy.totalUnavailable)

  const showTitle = () => {
    if (state.donation) {
      title.className = "title"
      title.textContent = copy.donateTo(state.donation.link.title)
    } else if (state.missing || state.lookupUnavailable) {
      title.className = "title"
      title.textContent = copy.brand
    } else {
      title.className = "skeleton title-skeleton"
      title.textContent = ""
    }
    if (state.live) header.append(live)
    else live.remove()
  }

  const showTotals = () => {
    const shown = counter.shown()
    if (state.missing) {
      amount = undefined
      totals.className = "total"
      totals.replaceChildren(
        el("div", "missing-title", copy.missingTitle),
        el("div", "muted", copy.missingBody),
      )
      return
    }
    if (!shown) {
      amount = undefined
      const unavailable = state.donation ? state.unavailable : state.lookupUnavailable
      totals.className = unavailable ? "total" : "total loading"
      totals.replaceChildren(
        el("div", "raised", copy.raised),
        ...(unavailable
          ? [el("div", "muted", copy.totalUnavailable)]
          : [el("div", "skeleton amount-skeleton"), el("div", "skeleton count-skeleton")]),
      )
      return
    }
    if (amount && countLine) {
      countLine.textContent = countText(shown.count)
      return
    }
    totals.className = "total"
    amount = el("div", "amount")
    setReels(amount, shown.dollars)
    amountRow = el("div", "amount-row", amount)
    countLine = el("div", "muted count", countText(shown.count))
    const canvas = el("canvas", "particles")
    canvas.setAttribute("aria-hidden", "true")
    particles = particleLayer(canvas)
    totals.replaceChildren(canvas, el("div", "raised", copy.raised), amountRow, countLine)
  }

  /** The count ticks from `from` to `to` over `ms`. */
  const tickCount = (from: number, to: number, ms: number) => {
    let start: number | undefined
    const step = (now: number) => {
      start ??= now
      const t = Math.min(1, (now - start) / ms)
      const k = 1 - (1 - t) ** 3
      if (countLine) countLine.textContent = countText(Math.round(from + (to - from) * k))
      if (t < 1) options.frame(step)
    }
    options.frame(step)
  }

  const burstFromTotal = (count: number, power: number) => {
    if (!amount || !particles) return
    const canvas = totals.querySelector("canvas")
    if (!canvas) return
    const box = canvas.getBoundingClientRect()
    const at = amount.getBoundingClientRect()
    particles.burst(
      at.left - box.left + at.width / 2,
      at.top - box.top + at.height / 2,
      count,
      power,
    )
  }

  const showMilestone = (dollars: number) => {
    const line = el("div", "milestone", copy.passed(formatDollars(dollars)))
    totals.append(line)
    if (!still() && typeof line.animate === "function") {
      line.animate(
        [
          { transform: "translateY(6px)", opacity: 0 },
          { transform: "translateY(0)", opacity: 1, offset: 0.12 },
          { transform: "translateY(0)", opacity: 1, offset: 0.85 },
          { transform: "translateY(0)", opacity: 0 },
        ],
        { duration: MILESTONE_MS, easing: "ease-out", fill: "forwards" },
      )
    }
    setTimeout(() => line.remove(), MILESTONE_MS)
  }

  const move = (change: TotalMove) => {
    showTotals()
    if (!amount || !amountRow || !countLine) return
    const row = amountRow
    const target = amount
    if (change.kind === "first") {
      if (still()) {
        setReels(target, change.to.dollars)
        fade(target)
        return
      }
      const wait = Math.max(0, REVEAL_MS - (performance.now() - mountedAt))
      countLine.textContent = countText(0)
      setTimeout(() => tickCount(0, change.to.count, 1_250), wait)
      rollIn(target, change.to.dollars, 1_250, wait).then(() => {
        shimmer(row)
        live.classList.add("pulsing")
      })
      return
    }
    // A higher total: the emotional moment.
    const added = `+${formatDollars(change.added)}`
    if (still()) {
      setReels(target, change.to.dollars)
      fade(target)
      countLine.textContent = countText(change.to.count)
      if (change.added > 0) chip(row, added, true)
      if (change.milestone) showMilestone(change.milestone.dollars)
      return
    }
    const big = change.milestone?.big ? 2.2 : change.milestone ? 1.6 : 1
    burstFromTotal(Math.round(26 * big), big)
    ripple(row)
    spring(target)
    brighten(flash)
    if (change.added > 0) chip(row, added, false)
    rollUp(target, change.from.dollars, change.to.dollars).then(() => {
      if (change.milestone) {
        shimmer(row)
        shimmer(row, 260)
      }
    })
    countLine.textContent = countText(change.to.count)
    flip(countLine)
    if (change.milestone) showMilestone(change.milestone.dollars)
  }

  /** The amount the Donate button sends, or why it sends none. */
  const chosen = (): { dollars: number } | { blocked: string } => {
    const { choice } = state
    const dollars = choice.kind === "preset" ? choice.dollars : parseDollars(choice.text)
    if (dollars === undefined) return { blocked: copy.enterAmount }
    if (dollars > MAX_DOLLARS) return { blocked: copy.overMax(formatDollars(MAX_DOLLARS)) }
    return { dollars }
  }

  const openLink = (className: string, label: string, dollars: number) => {
    const url = donateUrl(walletOrigin, code, dollars)
    const link = el("a", className, label)
    link.href = url
    link.target = "_blank"
    link.rel = "noopener noreferrer"
    link.addEventListener("click", (event) => {
      if (options.openTab(url)) event.preventDefault()
      // After the click's default action, which needs the link in the document.
      setTimeout(() => {
        state.opened = dollars
        showActions()
      })
    })
    return link
  }

  const donateButton = () => {
    if (!counter.shown() && !state.unavailable) return el("div", "donate waiting", copy.loading)
    const pick = chosen()
    if ("blocked" in pick) return el("div", "donate blocked", pick.blocked)
    return openLink("donate", copy.donate(formatDollars(pick.dollars)), pick.dollars)
  }

  const amountChoice = () => {
    const { choice } = state
    if (choice.kind === "other") {
      const input = el("input", "other-input")
      input.inputMode = "numeric"
      input.autocomplete = "off"
      input.value = choice.text
      input.setAttribute("aria-label", copy.otherLabel)
      input.addEventListener("input", () => {
        input.value = input.value.replace(/\D/g, "").slice(0, 9)
        state.choice = { kind: "other", text: input.value }
        actions.querySelector(".donate")?.replaceWith(donateButton())
      })
      const back = el("button", "other-close", svg(CLOSE))
      back.type = "button"
      back.setAttribute("aria-label", copy.presets)
      back.addEventListener("click", () => choose({ kind: "preset", dollars: DEFAULT_PRESET }))
      const field = el(
        "label",
        "other-field",
        el("span", "currency", "$"),
        input,
        el("span", "up-to", copy.upTo(formatDollars(MAX_DOLLARS))),
        back,
      )
      queueMicrotask(() => input.focus())
      return el("div", "amounts", field)
    }
    const pill = (label: string, selected: boolean, next: Choice) => {
      const button = el("button", selected ? "pill selected" : "pill", label)
      button.type = "button"
      button.setAttribute("aria-pressed", String(selected))
      button.addEventListener("click", () => choose(next))
      return button
    }
    return el(
      "div",
      "amounts",
      ...PRESETS.map((dollars) =>
        pill(formatDollars(dollars), choice.dollars === dollars, { kind: "preset", dollars }),
      ),
      pill(copy.other, false, { kind: "other", text: "" }),
    )
  }

  const footer = () => {
    const row = el("div", "footer", svg(LOCK))
    if (state.donation) row.append(el("span", "unseen", copy.unseen))
    const terms = httpsUrl(state.donation?.link.terms)
    if (terms) {
      const link = el("a", "terms", copy.terms)
      link.href = terms
      link.target = "_blank"
      link.rel = "noopener noreferrer"
      row.append(el("span", "dot", "·"), link)
    }
    return row
  }

  const nextActions = () => {
    if (state.opened !== undefined) {
      return el(
        "div",
        "actions",
        el(
          "div",
          "opened",
          el("div", "opened-title", copy.openedTitle),
          el("div", "opened-body", copy.openedBody(formatDollars(state.opened))),
        ),
        openLink("donate secondary", copy.openWallet, state.opened),
      )
    }
    if (state.missing || (!state.donation && state.lookupUnavailable)) return el("div", "actions")
    return el("div", "actions", amountChoice(), donateButton(), footer())
  }

  const showActions = () => {
    const next = nextActions()
    actions.replaceWith(next)
    actions = next
  }

  const render = () => {
    showTitle()
    showTotals()
    showActions()
  }

  const choose = (choice: Choice) => {
    state.choice = choice
    showActions()
  }

  /** The link, or undefined after a failed read, which the next tick retries. */
  const lookUp = async (): Promise<Donation | null | undefined> => {
    try {
      source ??= await options.source()
      return (await source.donation()) ?? null
    } catch (error) {
      console.warn("[xcard] the donation link could not be read:", error)
      return undefined
    }
  }

  const read = async () => {
    if (!state.donation) {
      const found = await lookUp()
      state.lookupUnavailable = found === undefined
      if (found !== undefined) state.missing = found === null
      state.donation = found ?? undefined
      render()
    }
    const donation = state.donation
    if (!donation || !source) return
    let total: { total: bigint; count: number }
    try {
      total = await source.total(donation)
    } catch (error) {
      console.warn("[xcard] the total could not be read:", error)
      state.live = false
      state.unavailable = true
      render()
      return
    }
    const first = !counter.shown()
    const wasLive = state.live
    state.live = true
    const change = counter.read({
      dollars: wholeDollars(total.total, donation.decimals),
      count: total.count,
    } satisfies Shown)
    if (first || !wasLive) render()
    if (change) move(change)
  }

  const refresh = () => {
    if (reading || document.hidden) return
    reading = true
    read()
      .catch((error: unknown) => console.warn("[xcard] the card could not refresh:", error))
      .finally(() => {
        reading = false
      })
  }

  render()
  refresh()
  options.every(options.refreshMs ?? REFRESH_MS, refresh)
  document.addEventListener("visibilitychange", refresh)
}
