import { accountAvailability, normalizeTag, tagSuggestions, validTag, type TagAvailability, type TagStatus } from "./tagAvailability"
import { start } from "./start.copy"

const DEBOUNCE_MS = 350
const PLACEHOLDER_MS = 2600
const EXAMPLES = ["maya", "leo", "private-otter"]
const PAST_USERS_URL = "https://wallet.zk.money/?welcome-back"

/** Progressive tag check, pay-page line and wallet handoff. The markup opens the wallet without JS. */
export function mountStart(
  root: HTMLElement,
  reduceMotion: boolean,
  availability: TagAvailability = accountAvailability(location.hostname),
) {
  const input = root.querySelector<HTMLInputElement>("[data-tag-input]")
  const status = root.querySelector<HTMLElement>("[data-tag-status]")
  const continueLink = root.querySelector<HTMLAnchorElement>("[data-tag-continue]")
  const pastLink = root.querySelector<HTMLAnchorElement>("[data-past-tag]")
  const suggestions = root.querySelector<HTMLElement>("[data-tag-suggestions]")
  const payPage = root.querySelector<HTMLElement>("[data-pay-page]")
  if (!input || !status || !continueLink || !pastLink || !suggestions || !payPage) return

  let timer = 0
  let placeholderTimer = 0
  let placeholderIndex = 0
  let request = 0
  let focused = false

  const walletHref = (tag: string) => {
    const url = new URL("https://wallet.zk.money/")
    url.searchParams.set("flow", "tag")
    if (tag) url.searchParams.set("tag", tag)
    return url.href
  }

  const renderPayPage = (tag: string) => {
    payPage.textContent = `Your pay page: zk.money/pay/${tag || start.preview.sample}`
  }

  const render = (state: TagStatus | "idle", tag: string) => {
    status.textContent = start.status[state]
    status.dataset.state = state
    input.setAttribute("aria-invalid", String(state === "invalid"))
    const usable = state === "available" || state === "unavailable"
    const showTag = state !== "idle" && state !== "invalid" && Boolean(tag)
    continueLink.setAttribute("aria-disabled", String(!usable))
    continueLink.tabIndex = usable ? 0 : -1
    continueLink.href = walletHref(usable ? tag : "")
    if (state !== "taken") {
      suggestions.replaceChildren()
      suggestions.hidden = true
    }
    renderPayPage(showTag ? tag : "")
  }

  const showSuggestions = async (tag: string, id: number) => {
    const candidates = await tagSuggestions(tag, availability)
    if (id !== request || candidates.length === 0) return
    suggestions.replaceChildren(
      ...candidates.map((candidate) => {
        const button = document.createElement("button")
        button.type = "button"
        button.className = "start__suggestion"
        button.textContent = `@${candidate}`
        button.setAttribute("aria-label", `Use ${candidate}`)
        button.addEventListener("click", () => {
          input.value = candidate
          check()
          input.focus()
        })
        return button
      }),
    )
    suggestions.hidden = false
  }

  const check = () => {
    const tag = normalizeTag(input.value) ?? ""
    window.clearTimeout(timer)
    const id = ++request
    if (!input.value.trim()) {
      render("idle", "")
      return
    }
    if (!tag || !validTag(tag)) {
      render("invalid", tag)
      return
    }
    render("checking", tag)
    timer = window.setTimeout(async () => {
      let result: TagStatus
      try {
        result = await availability.check(tag)
      } catch {
        result = "unavailable"
      }
      if (id !== request) return
      const state = result === "available" || result === "taken" ? result : "unavailable"
      render(state, tag)
      if (state === "taken") void showSuggestions(tag, id)
    }, DEBOUNCE_MS)
  }

  const stopPlaceholder = () => window.clearTimeout(placeholderTimer)
  const cyclePlaceholder = () => {
    stopPlaceholder()
    if (focused || input.value || reduceMotion) return
    input.placeholder = EXAMPLES[placeholderIndex % EXAMPLES.length]
    placeholderIndex += 1
    placeholderTimer = window.setTimeout(cyclePlaceholder, PLACEHOLDER_MS)
  }

  input.addEventListener("focus", () => {
    focused = true
    stopPlaceholder()
    input.placeholder = EXAMPLES[0]
  })
  input.addEventListener("blur", () => {
    focused = false
    const tag = normalizeTag(input.value)
    if (tag) input.value = tag
    cyclePlaceholder()
  })
  input.addEventListener("input", () => {
    stopPlaceholder()
    check()
  })
  continueLink.addEventListener("click", (event) => {
    const state = status.dataset.state
    if (state !== "available" && state !== "unavailable") event.preventDefault()
  })
  pastLink.href = PAST_USERS_URL
  render("idle", "")
  renderPayPage("")
  cyclePlaceholder()
}