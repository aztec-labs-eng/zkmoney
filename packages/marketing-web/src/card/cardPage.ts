import { walletHref } from "../metrics"
import { mountVault } from "../vault"
import { isCardRegion, isValidEmail, normalizeEmail, type CardRegion } from "./regions"

const WALLET_HOST = /^wallet(\.staging)?\.zk\.money$/
const SHARE_URL = "https://zk.money/card/"

export interface WaitlistSubmission {
  email: string
  region: CardRegion
}

export type SubmitWaitlist = (entry: WaitlistSubmission) => Promise<void>

export interface CardPageOptions {
  pageHref?: string
  referrer?: string
  reduceMotion?: boolean
  copyText?: (text: string) => Promise<boolean>
  submit?: SubmitWaitlist
}

const noopSubmit: SubmitWaitlist = async () => {}

async function defaultCopyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = Object.assign(document.createElement("textarea"), { value: text, readOnly: true })
    document.body.append(area)
    area.select()
    try {
      return document.execCommand("copy")
    } catch {
      return false
    } finally {
      area.remove()
    }
  }
}

export function mountCardPage(doc: Document, options: CardPageOptions = {}) {
  const pageHref = options.pageHref ?? location.href
  const referrer = options.referrer ?? doc.referrer
  const submit = options.submit ?? noopSubmit
  const copyText = options.copyText ?? defaultCopyText
  const reduceMotion =
    options.reduceMotion ??
    (typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false)

  doc.documentElement.classList.add("js")

  doc.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((a) => {
    try {
      const url = new URL(a.href, pageHref)
      if (WALLET_HOST.test(url.hostname)) {
        a.href = walletHref(url.toString(), pageHref, referrer)
      }
    } catch {
      // Leave non-URL hrefs untouched.
    }
  })

  const vault = doc.querySelector<HTMLElement>("[data-vault]")
  if (vault && typeof IntersectionObserver !== "undefined") {
    mountVault(vault, reduceMotion)
  }

  const form = doc.querySelector<HTMLFormElement>("[data-waitlist-form]")
  if (!form) return

  const emailInput = form.querySelector<HTMLInputElement>('input[name="email"]')!
  const emailValidMark = form.querySelector<HTMLElement>("[data-email-valid]")
  const regionSelect = form.querySelector<HTMLSelectElement>('select[name="region"]')!
  const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]')!
  const submitLabelEl = submitBtn.querySelector("span") ?? submitBtn
  const errorBox = form.querySelector<HTMLElement>("[data-waitlist-error]")!
  const doneBox = doc.querySelector<HTMLElement>("[data-waitlist-done]")!
  const doneRegion = doc.querySelector<HTMLElement>("[data-waitlist-done-region]")!
  const shareBtn = doc.querySelector<HTMLButtonElement>("[data-waitlist-share]")
  const resetBtn = doc.querySelector<HTMLButtonElement>("[data-waitlist-reset]")!

  const defaultLabel = submitLabelEl.textContent ?? "Get early access"
  const busyLabel = submitBtn.dataset.submitting ?? "Reserving spot…"
  const shareDefaultLabel = shareBtn?.textContent?.trim() ?? "Copy waitlist link"
  const shareCopiedLabel = shareBtn?.dataset.copiedLabel ?? "Waitlist link copied"
  const msgEmailRequired = form.dataset.errEmailRequired ?? "Enter your email address."
  const msgEmailInvalid = form.dataset.errEmailInvalid ?? "Enter a valid email address."
  const msgRegionRequired = form.dataset.errRegionRequired ?? "Select your region."

  const syncSelectPlaceholder = () => {
    regionSelect.dataset.empty = String(regionSelect.value === "")
  }
  const syncEmailValidMark = () => {
    if (emailValidMark) emailValidMark.hidden = !isValidEmail(emailInput.value)
  }
  syncSelectPlaceholder()
  syncEmailValidMark()

  const clearError = () => {
    errorBox.hidden = true
    errorBox.textContent = ""
    emailInput.removeAttribute("aria-invalid")
    regionSelect.removeAttribute("aria-invalid")
  }

  const showError = (message: string, target: HTMLElement, moveFocus = true) => {
    errorBox.textContent = message
    errorBox.hidden = false
    target.setAttribute("aria-invalid", "true")
    if (moveFocus) target.focus()
  }

  emailInput.addEventListener("input", () => {
    syncEmailValidMark()
    if (emailInput.hasAttribute("aria-invalid")) clearError()
  })

  emailInput.addEventListener("blur", () => {
    const trimmed = normalizeEmail(emailInput.value)
    if (trimmed && !isValidEmail(trimmed)) {
      showError(msgEmailInvalid, emailInput, false)
    }
  })

  regionSelect.addEventListener("change", () => {
    syncSelectPlaceholder()
    if (regionSelect.hasAttribute("aria-invalid")) clearError()
  })

  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    clearError()

    const email = normalizeEmail(emailInput.value)
    if (!email) {
      showError(msgEmailRequired, emailInput)
      return
    }
    if (!isValidEmail(email)) {
      showError(msgEmailInvalid, emailInput)
      return
    }

    const region = regionSelect.value
    if (!isCardRegion(region)) {
      showError(msgRegionRequired, regionSelect)
      return
    }

    submitBtn.disabled = true
    submitLabelEl.textContent = busyLabel

    try {
      await submit({ email, region })
      doneRegion.textContent = region
      form.hidden = true
      doneBox.hidden = false
      ;(shareBtn ?? resetBtn).focus()
    } finally {
      submitBtn.disabled = false
      submitLabelEl.textContent = defaultLabel
    }
  })

  shareBtn?.addEventListener("click", async () => {
    const ok = await copyText(SHARE_URL)
    if (!ok) return
    shareBtn.textContent = shareCopiedLabel
    shareBtn.dataset.copied = "true"
  })

  resetBtn.addEventListener("click", () => {
    doneBox.hidden = true
    form.reset()
    syncSelectPlaceholder()
    syncEmailValidMark()
    clearError()
    if (shareBtn) {
      shareBtn.textContent = shareDefaultLabel
      delete shareBtn.dataset.copied
    }
    form.hidden = false
    emailInput.focus()
  })
}
