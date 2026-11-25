/**
 * The donation card X shows as a Player Card: the total a link has raised, read again as often as
 * the tier's features document says (a minute by default) while the page is visible, and a Donate button that opens zk.money in a new tab, where the donor's
 * passkey confirms it. The total counts up as it lands, and each new donation pulses it. Framed by
 * another site, such as X, a new tab keeps that site's sandbox, which the wallet refuses to load in,
 * so there the card points to the post's link, and an amount copies its wallet link to paste
 * into a browser.
 */
import type { DonationLink } from "@obsidion/sdk/donation"
import copy from "./donateCard.copy"
import {
  DEFAULT_PRESET,
  donateUrl,
  formatDollars,
  MAX_DOLLARS,
  parseDollars,
  PRESETS,
  wholeDollars,
} from "./donateAmount"
import type { CardSource } from "./cardSource"

/** How often the card tries again when its source would not load. */
export const RETRY_MS = 60_000
const COUNT_MS = 1_200
/** How long a new donation's chip stays. */
const CHIP_MS = 1_800

interface Shown {
  dollars: number
  count: number
}

export interface DonateCardOptions {
  root: HTMLElement
  /** The link the page's query names; undefined when it names none. */
  link: DonationLink | undefined
  /** `?amount=`, in whole dollars. */
  amount?: number
  walletOrigin: string
  source: (link: DonationLink) => Promise<CardSource>
  /** Opens a URL in a new tab; false when the browser refused, so the link's own target opens it. */
  openTab: (url: string) => boolean
  /** Copies text to the clipboard; set only where the card can't open the wallet. */
  copyText?: (text: string) => Promise<boolean>
  every: (ms: number, run: () => void) => void
  reducedMotion: () => boolean
  frame: (step: (now: number) => void) => void
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: string | Partial<HTMLElementTagNameMap[K]>,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(
    document.createElement(tag),
    typeof props === "string" ? { className: props } : props,
  )
  node.append(...children)
  return node
}

const svg = (markup: string) => el("template", { innerHTML: markup }).content.firstElementChild!

const SHIELD = `<svg class="badge" width="44" height="44" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="10" fill="#0F3D91"/><path d="M20 8l10 4v7c0 6.5-4.3 11.2-10 13-5.7-1.8-10-6.5-10-13v-7l10-4Z" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linejoin="round"/><path d="M15.5 20l3 3 6-6" fill="none" stroke="#7FD4FF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
const LOCK = `<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V8a5 5 0 0 1 10 0v3" fill="none" stroke="#8B8FA8" stroke-width="2"/><rect x="5" y="11" width="14" height="10" rx="2" fill="#8B8FA8"/></svg>`
const COPY = `<svg class="copy-icon" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`
const CLOSE = `<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="#BFC2D7" stroke-width="2.4" stroke-linecap="round"/></svg>`

const tabLink = (className: string, label: string, href: string) =>
  el("a", { className, href, target: "_blank", rel: "noopener noreferrer" }, label)

export function mountDonateCard(options: DonateCardOptions): void {
  const { root, link, walletOrigin, frame, reducedMotion: still } = options
  /** `failed`: the last read of the total failed. */
  let total: "waiting" | "failed" | "live" = "waiting"
  /** A preset's dollars, or the Other field's text. */
  let choice: number | string =
    options.amount === undefined || PRESETS.includes(options.amount)
      ? options.amount ?? DEFAULT_PRESET
      : String(options.amount)
  /** The amount sent to zk.money, once Donate opened it. */
  let opened: number | undefined
  /** The wallet link last copied, or the one the clipboard refused, which is then shown to copy by hand. */
  let copied: { url: string; ok: boolean } | undefined
  let source: CardSource | undefined
  let reading = false
  let polling = false
  /** The total on screen, which only ever goes up. */
  let shown: Shown | undefined

  const title = el("div", "title", link ? copy.donateTo(link.title) : copy.brand)
  const subtitle = !link
    ? el("div", "subtitle", copy.subtitle)
    : link.verified
    ? el("div", "subtitle verified", copy.verified)
    : el(
        "div",
        "subtitle unverified",
        copy.unverified(`${link.recipient.slice(0, 6)}…${link.recipient.slice(-4)}`),
      )
  const live = el("div", "live", el("span", "live-dot"), copy.live)
  const header = el(
    "div",
    "top",
    el("div", "identity", svg(SHIELD), el("div", "names", title, subtitle)),
  )
  const totals = el("div", "total")
  const actions = el("div", "actions")
  root.replaceChildren(el("main", "card", header, totals, actions))
  if (!link) {
    totals.replaceChildren(
      el("div", "missing-title", copy.missingTitle),
      el("div", "muted", copy.missingBody),
    )
    return
  }

  const amount = el("div", "amount")
  const row = el("div", "amount-row", amount)
  const count = el("div", "muted count")

  const showTotals = () => {
    if (!shown) {
      totals.replaceChildren(
        el("div", "raised", copy.raised),
        total === "failed"
          ? el("div", "muted", copy.totalUnavailable)
          : el("div", "skeleton amount-skeleton"),
      )
      return
    }
    count.textContent = total === "live" ? copy.donations(shown.count) : copy.totalUnavailable
    if (!totals.contains(row)) totals.replaceChildren(el("div", "raised", copy.raised), row, count)
  }

  /** The total counts up to `to`; a higher one pulses, with the difference beside it. */
  const show = (from: Shown | undefined, to: Shown) => {
    const text = formatDollars(to.dollars)
    amount.setAttribute("aria-label", text)
    if (still()) amount.textContent = text
    else {
      const start = from?.dollars ?? 0
      let began: number | undefined
      const step = (now: number) => {
        began ??= now
        const t = Math.min(1, (now - began) / COUNT_MS)
        amount.textContent = formatDollars(
          Math.round(start + (to.dollars - start) * (1 - (1 - t) ** 3)),
        )
        if (t < 1) frame(step)
      }
      frame(step)
    }
    if (!from || to.dollars <= from.dollars) return
    const chip = el("span", "chip", `+${formatDollars(to.dollars - from.dollars)}`)
    chip.ariaHidden = "true"
    row.append(chip)
    setTimeout(() => chip.remove(), CHIP_MS)
    row.classList.remove("pulse")
    void row.offsetWidth
    row.classList.add("pulse")
  }

  const openLink = (className: string, label: string, dollars: number) => {
    const url = donateUrl(walletOrigin, link, dollars)
    const anchor = tabLink(className, label, url)
    anchor.addEventListener("click", (event) => {
      if (options.openTab(url)) event.preventDefault()
      // After the click's default action, which needs the link in the document.
      setTimeout(() => {
        opened = dollars
        showActions()
      })
    })
    return anchor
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

  const copyLink = async (dollars: number) => {
    const url = donateUrl(walletOrigin, link, dollars)
    copied = { url, ok: await options.copyText!(url) }
    showActions()
  }

  const copyAmounts = () => {
    const pills = PRESETS.map((dollars) => {
      const selected = copied?.url === donateUrl(walletOrigin, link, dollars)
      const className = selected ? "pill copy-pill selected" : "pill copy-pill"
      const props = { className, type: "button" as const, ariaPressed: String(selected) }
      const button = el("button", props, formatDollars(dollars), svg(COPY))
      button.addEventListener("click", () => void copyLink(dollars))
      return button
    })
    return el("div", "amounts", ...pills)
  }

  const copyStatus = () => {
    if (!copied) return el("div", "hint")
    if (copied.ok) return el("div", "hint", copy.pasteToDonate)
    const field = el("input", { className: "copy-field", readOnly: true, value: copied.url })
    field.addEventListener("focus", () => field.select())
    return el("div", "hint", copy.copyByHand, field)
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
        input.value = input.value.replace(/\D/g, "").slice(0, 6)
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

  // The SDK keeps only https terms.
  const footer = () =>
    el(
      "div",
      "footer",
      svg(LOCK),
      el("span", "unseen", copy.unseen),
      ...(link.terms ? [el("span", "dot", "·"), tabLink("terms", copy.terms, link.terms)] : []),
    )

  const showActions = () => {
    if (options.copyText) {
      const postLink = el("div", "post-link", copy.tapPostLink)
      actions.replaceChildren(postLink, copyAmounts(), copyStatus(), footer())
      return
    }
    if (opened === undefined) {
      actions.replaceChildren(amountChoice(), donateButton(), footer())
      return
    }
    actions.replaceChildren(
      el(
        "div",
        "opened",
        el("div", "opened-title", copy.openedTitle),
        el("div", "opened-body", copy.openedBody(formatDollars(opened))),
      ),
      openLink("donate secondary", copy.openWallet, opened),
    )
  }

  const choose = (next: number | string) => {
    choice = next
    showActions()
  }

  const setTotal = (next: typeof total) => {
    if (next === total) return
    total = next
    if (total === "live") header.append(live)
    else live.remove()
    showActions()
  }

  const read = async () => {
    try {
      source ??= await options.source(link)
      poll(source.refreshMs)
      const next = await source.total()
      const from = shown
      const to = { dollars: wholeDollars(next.total, source.decimals), count: next.count }
      // The source only ever adds, so a lower read is a glitch and the card never counts down.
      const lower =
        from &&
        (to.dollars < from.dollars || (to.dollars === from.dollars && to.count <= from.count))
      setTotal("live")
      if (!lower) shown = to
      showTotals()
      if (!lower) show(from, to)
    } catch (error) {
      console.warn("[xcard] the total could not be read:", error)
      setTotal("failed")
      showTotals()
      poll(source?.refreshMs ?? RETRY_MS)
    }
  }

  const poll = (ms: number) => {
    if (polling) return
    polling = true
    options.every(ms, refresh)
  }

  const refresh = () => {
    if (reading || document.hidden) return
    reading = true
    read().finally(() => {
      reading = false
    })
  }

  showTotals()
  showActions()
  refresh()
  document.addEventListener("visibilitychange", refresh)
}
