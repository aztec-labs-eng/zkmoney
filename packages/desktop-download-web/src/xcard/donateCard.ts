/**
 * The donation card X shows as a Player Card: the total a link has raised, read again every 10 s
 * while the page is visible, and a Donate button that opens zk.money in a new tab, where the donor's
 * passkey confirms it. The card reveals itself when X starts it, rolls the total in, and celebrates
 * each new donation and each round $1,000 it passes.
 */
import copy from "./donateCard.copy"
import { el, flourish, particleLayer, play, rollIn, rollUp, setReels } from "./cardMotion"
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

export const REFRESH_MS = 10_000
/** How long the reveal waits before rolling a total that is already there. */
const REVEAL_MS = 450

interface Shown {
  dollars: number
  count: number
}

export interface DonateCardOptions {
  root: HTMLElement
  /** The short link's code, as it appears in /d/<code>. */
  code: string
  /** `?amount=`, in whole dollars. */
  amount?: number
  walletOrigin: string
  source: () => Promise<CardSource>
  /** Opens a URL in a new tab; false when the browser refused, so the link's own target opens it. */
  openTab: (url: string) => boolean
  every: (ms: number, run: () => void) => void
  reducedMotion: () => boolean
  frame: (step: (now: number) => void) => void
  refreshMs?: number
}

const svg = (markup: string) => el("template", { innerHTML: markup }).content.firstElementChild!

const SHIELD = `<svg class="badge" width="44" height="44" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="10" fill="#0F3D91"/><path d="M20 8l10 4v7c0 6.5-4.3 11.2-10 13-5.7-1.8-10-6.5-10-13v-7l10-4Z" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linejoin="round"/><path d="M15.5 20l3 3 6-6" fill="none" stroke="#7FD4FF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
const LOCK = `<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V8a5 5 0 0 1 10 0v3" fill="none" stroke="#8B8FA8" stroke-width="2"/><rect x="5" y="11" width="14" height="10" rx="2" fill="#8B8FA8"/></svg>`
const CLOSE = `<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="#BFC2D7" stroke-width="2.4" stroke-linecap="round"/></svg>`

const tabLink = (className: string, label: string, href: string) =>
  el("a", { className, href, target: "_blank", rel: "noopener noreferrer" }, label)

export function mountDonateCard(options: DonateCardOptions): void {
  const { root, code, walletOrigin, frame, reducedMotion: still } = options
  /** `unavailable`: the link could not be read yet, so whether it exists is unknown. */
  let link: Donation | "loading" | "missing" | "unavailable" = "loading"
  /** `failed`: the last read of the total failed. */
  let total: "waiting" | "failed" | "live" = "waiting"
  /** A preset's dollars, or the Other field's text. */
  let choice: number | string =
    options.amount === undefined || PRESETS.includes(options.amount)
      ? options.amount ?? DEFAULT_PRESET
      : String(options.amount)
  /** The amount sent to zk.money, once Donate opened it. */
  let opened: number | undefined
  let source: CardSource | undefined
  let reading = false
  /** The total on screen, which only ever goes up. */
  let shown: Shown | undefined
  const mountedAt = performance.now()
  const found = () => (typeof link === "object" ? link : undefined)

  const flash = el("div", "flash")
  const badge = svg(SHIELD)
  const title = el("div", "title")
  const live = el("div", "live", el("span", "live-dot"), copy.live)
  const header = el(
    "div",
    "top",
    el("div", "identity", badge, el("div", "names", title, el("div", "subtitle", copy.subtitle))),
  )
  const totals = el("div", "total")
  const actions = el("div", "actions")
  const sweep = el("div", still() ? "sweep" : "sweep revealing")
  root.replaceChildren(el("main", "card", sweep, flash, header, totals, actions))
  if (!still()) badge.classList.add("popping")

  const amount = el("div", "amount")
  const row = el("div", "amount-row", amount)
  const count = el("div", "muted count")
  const canvas = el("canvas", { className: "particles", ariaHidden: "true" })
  const burst = particleLayer(canvas)
  const countText = (n: number) => (total === "live" ? copy.donations(n) : copy.totalUnavailable)

  const showTotals = () => {
    if (shown) {
      count.textContent = countText(shown.count)
      if (totals.contains(row)) return
      setReels(amount, shown.dollars)
      totals.className = "total"
      totals.replaceChildren(canvas, el("div", "raised", copy.raised), row, count)
    } else if (link === "missing") {
      totals.className = "total"
      totals.replaceChildren(
        el("div", "missing-title", copy.missingTitle),
        el("div", "muted", copy.missingBody),
      )
    } else {
      const failed = found() ? total === "failed" : link === "unavailable"
      totals.className = failed ? "total" : "total loading"
      totals.replaceChildren(
        el("div", "raised", copy.raised),
        ...(failed
          ? [el("div", "muted", copy.totalUnavailable)]
          : [el("div", "skeleton amount-skeleton"), el("div", "skeleton count-skeleton")]),
      )
    }
  }

  /** The count ticks up from 0 to `to`. */
  const tickCount = (to: number) => {
    let start: number | undefined
    const step = (now: number) => {
      start ??= now
      const t = Math.min(1, (now - start) / 1_250)
      count.textContent = countText(Math.round(to * (1 - (1 - t) ** 3)))
      if (t < 1) frame(step)
    }
    frame(step)
  }

  /** The first total rolls in; a higher one rolls up and celebrates, more at each round $1,000. */
  const move = (from: Shown | undefined, to: Shown) => {
    count.textContent = countText(to.count)
    const passed = Math.floor(to.dollars / 1_000) * 1_000
    const milestone = from && passed > from.dollars ? passed : undefined
    if (still()) {
      setReels(amount, to.dollars)
      play(amount, "fade")
    } else if (!from) {
      const wait = Math.max(0, REVEAL_MS - (performance.now() - mountedAt))
      count.textContent = countText(0)
      setTimeout(() => tickCount(to.count), wait)
      rollIn(amount, to.dollars, 1_250, wait).then(() => {
        flourish(row, "shimmer")
        live.classList.add("pulsing")
      })
    } else {
      const big = Math.floor(to.dollars / 10_000) > Math.floor(from.dollars / 10_000)
      const power = big ? 2.2 : milestone ? 1.6 : 1
      burst(amount, Math.round(26 * power), power)
      flourish(row, "ripple")
      play(amount, "spring")
      play(flash, "brighten")
      play(count, "flip")
      rollUp(amount, from.dollars, to.dollars).then(() => {
        if (!milestone) return
        flourish(row, "shimmer")
        setTimeout(() => flourish(row, "shimmer"), 260)
      })
    }
    if (from && to.dollars > from.dollars) {
      flourish(row, "chip", `+${formatDollars(to.dollars - from.dollars)}`, still()).ariaHidden =
        "true"
    }
    if (milestone) flourish(totals, "milestone", copy.passed(formatDollars(milestone)), still())
  }

  const openLink = (className: string, label: string, dollars: number) => {
    const url = donateUrl(walletOrigin, code, dollars)
    const link = tabLink(className, label, url)
    link.addEventListener("click", (event) => {
      if (options.openTab(url)) event.preventDefault()
      // After the click's default action, which needs the link in the document.
      setTimeout(() => {
        opened = dollars
        showActions()
      })
    })
    return link
  }

  const donateButton = () => {
    if (total === "waiting") return el("div", "donate waiting", copy.loading)
    const dollars = typeof choice === "number" ? choice : parseDollars(choice)
    if (dollars === undefined) return el("div", "donate blocked", copy.enterAmount)
    if (dollars > MAX_DOLLARS) {
      return el("div", "donate blocked", copy.overMax(formatDollars(MAX_DOLLARS)))
    }
    return openLink("donate", copy.donate(formatDollars(dollars)), dollars)
  }

  const amountChoice = () => {
    if (typeof choice === "string") {
      const input = el("input", {
        className: "other-input",
        inputMode: "numeric",
        autocomplete: "off",
        value: choice,
        ariaLabel: copy.otherLabel,
      })
      input.addEventListener("input", () => {
        input.value = input.value.replace(/\D/g, "").slice(0, 9)
        choice = input.value
        actions.querySelector(".donate")?.replaceWith(donateButton())
      })
      const back = el(
        "button",
        { className: "other-close", type: "button", ariaLabel: copy.presets },
        svg(CLOSE),
      )
      back.addEventListener("click", () => choose(DEFAULT_PRESET))
      queueMicrotask(() => input.focus())
      const upTo = el("span", "up-to", copy.upTo(formatDollars(MAX_DOLLARS)))
      const field = el("label", "other-field", el("span", "currency", "$"), input, upTo, back)
      return el("div", "amounts", field)
    }
    const pill = (label: string, next: number | string) => {
      const selected = next === choice
      const props = { className: selected ? "pill selected" : "pill", type: "button" as const }
      const button = el("button", { ...props, ariaPressed: String(selected) }, label)
      button.addEventListener("click", () => choose(next))
      return button
    }
    const presets = PRESETS.map((dollars) => pill(formatDollars(dollars), dollars))
    return el("div", "amounts", ...presets, pill(copy.other, ""))
  }

  const footer = () => {
    const terms = httpsUrl(found()?.link.terms)
    return el(
      "div",
      "footer",
      svg(LOCK),
      ...(found() ? [el("span", "unseen", copy.unseen)] : []),
      ...(terms ? [el("span", "dot", "·"), tabLink("terms", copy.terms, terms)] : []),
    )
  }

  const showActions = () => {
    if (opened !== undefined) {
      actions.replaceChildren(
        el(
          "div",
          "opened",
          el("div", "opened-title", copy.openedTitle),
          el("div", "opened-body", copy.openedBody(formatDollars(opened))),
        ),
        openLink("donate secondary", copy.openWallet, opened),
      )
    } else if (link === "missing" || link === "unavailable") actions.replaceChildren()
    else actions.replaceChildren(amountChoice(), donateButton(), footer())
  }

  const choose = (next: number | string) => {
    choice = next
    showActions()
  }

  const render = () => {
    title.className = link === "loading" ? "skeleton title-skeleton" : "title"
    title.textContent = link === "loading" ? "" : copy.brand
    if (typeof link === "object") title.textContent = copy.donateTo(link.link.title)
    if (total === "live") header.append(live)
    else live.remove()
    showTotals()
    showActions()
  }

  const read = async () => {
    if (!found()) {
      try {
        source ??= await options.source()
        link = (await source.donation()) ?? "missing"
      } catch (error) {
        console.warn("[xcard] the donation link could not be read:", error)
        if (link === "loading") link = "unavailable"
      }
      render()
    }
    const donation = found()
    if (!donation || !source) return
    const next = await source.total(donation).catch((error: unknown) => {
      console.warn("[xcard] the total could not be read:", error)
    })
    if (!next) {
      total = "failed"
      render()
      return
    }
    const wasLive = total === "live"
    total = "live"
    const from = shown
    const to = { dollars: wholeDollars(next.total, donation.decimals), count: next.count }
    // The source only ever adds, so a lower read is a glitch and the card never counts down.
    const lower =
      from && (to.dollars < from.dollars || (to.dollars === from.dollars && to.count <= from.count))
    if (!lower) shown = to
    if (!wasLive) render()
    if (!lower) move(from, to)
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
