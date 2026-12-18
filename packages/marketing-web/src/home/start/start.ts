import {
  accountAvailability,
  normalizeTag,
  tagSuggestions,
  validTag,
  type TagAvailability,
  type TagStatus,
} from "./tagAvailability"
import { ping } from "../../metrics"
import { tierApex } from "../../tier"
import { start } from "./start.copy"

const DEBOUNCE_MS = 350
const PLACEHOLDER_MS = 2600
const EXAMPLES = ["maya", "leo", "private-otter"]

type State = TagStatus | "idle" | "error"

/** Live tag check and wallet handoff. The CTA stays enabled so every press gets an answer. */
export function mountStart(
  root: HTMLElement,
  reduceMotion: boolean,
  availability: TagAvailability = accountAvailability(location.hostname),
) {
  const form = root.querySelector<HTMLFormElement>("[data-tag-form]")
  const input = root.querySelector<HTMLInputElement>("[data-tag-input]")
  const status = root.querySelector<HTMLElement>("[data-tag-status]")
  const continueLink = root.querySelector<HTMLAnchorElement>("[data-tag-continue]")
  const pastLink = root.querySelector<HTMLAnchorElement>("[data-past-tag]")
  const suggestions = root.querySelector<HTMLElement>("[data-tag-suggestions]")
  if (!form || !input || !status || !continueLink || !pastLink || !suggestions) return
  const wallet = `https://wallet.${tierApex(window.location.hostname)}`

  let timer = 0
  let placeholderTimer = 0
  let placeholderIndex = 0
  let request = 0
  let focused = false
  let state: State = "idle"
  let lastCheck = ""
  let lastResult = ""

  const resultOf = (next: TagStatus) =>
    next === "unavailable"
      ? "unknown"
      : next === "available" || next === "taken" || next === "invalid"
      ? next
      : "unknown"
  const checked = (tag: string, result: "available" | "taken" | "invalid" | "unknown") => {
    // Only one ping per settled tag; a stale request or a re-render does not repeat it.
    if (tag === lastCheck && result === lastResult) return
    lastCheck = tag
    lastResult = result
    ping("marketing_tag_checked", { tag_result: result })
  }

  const walletHref = (tag: string) => {
    const url = new URL(`${wallet}/`)
    url.searchParams.set("flow", "tag")
    if (tag) url.searchParams.set("tag", tag)
    return url.href
  }

  const showError = (message: string) => {
    window.clearTimeout(timer)
    request += 1
    state = "error"
    status.textContent = message
    status.dataset.state = "error"
    input.setAttribute("aria-invalid", "true")
    input.focus()
  }

  const render = (next: TagStatus | "idle", tag: string) => {
    state = next
    status.textContent = start.status[next]
    status.dataset.state = next
    input.setAttribute("aria-invalid", "false")
    const usable = next === "available" || next === "unavailable"
    continueLink.href = walletHref(usable ? tag : "")
    if (next !== "taken") {
      suggestions.replaceChildren()
      suggestions.hidden = true
    }
  }

  const showSuggestions = async (tag: string, id: number) => {
    const candidates = await tagSuggestions(tag, availability)
    if (id !== request || candidates.length === 0) return
    suggestions.replaceChildren(
      ...candidates.map((candidate, index) => {
        const button = document.createElement("button")
        button.type = "button"
        button.className = "start__suggestion"
        button.textContent = `@${candidate}`
        button.setAttribute("aria-label", `Use ${candidate}`)
        button.addEventListener("click", () => {
          ping("marketing_tag_suggestion_tapped", { position: String(index + 1) })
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
    const typed = input.value
    if (!typed.trim()) {
      render("idle", "")
      lastCheck = ""
      lastResult = ""
      return
    }
    if (!tag || !validTag(tag)) {
      render("idle", "")
      timer = window.setTimeout(() => {
        if (id === request && input.value === typed) checked(typed.trim(), "invalid")
      }, DEBOUNCE_MS)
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
      const next = result === "available" || result === "taken" ? result : "unavailable"
      render(next, tag)
      checked(tag, resultOf(next))
      if (next === "taken") void showSuggestions(tag, id)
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
    input.setAttribute("aria-invalid", "false")
    check()
  })
  const claim = (tag: string, result: "available" | "unknown") => {
    ping("marketing_tag_claim_clicked", { tag_result: result })
    window.location.href = walletHref(tag)
  }
  const submit = () => {
    const tag = normalizeTag(input.value) ?? ""
    if (!input.value.trim()) {
      showError(start.error.empty)
      return
    }
    if (!tag || !validTag(tag)) {
      showError(start.error.rules)
      return
    }
    if (state === "taken") {
      showError(start.status.taken)
      return
    }
    if (state === "available" || state === "unavailable") {
      claim(tag, state === "available" ? "available" : "unknown")
      return
    }
    const id = ++request
    state = "checking"
    status.textContent = start.status.checking
    status.dataset.state = "checking"
    void availability
      .check(tag)
      .then((result) => {
        if (id !== request || tag !== (normalizeTag(input.value) ?? "")) return
        const next = result === "available" || result === "taken" ? result : "unavailable"
        render(next, tag)
        checked(tag, resultOf(next))
        if (next === "taken") {
          void showSuggestions(tag, id)
          showError(start.status.taken)
          return
        }
        claim(tag, resultOf(next) === "available" ? "available" : "unknown")
      })
      .catch(() => {
        if (id !== request || tag !== (normalizeTag(input.value) ?? "")) return
        render("unavailable", tag)
        checked(tag, "unknown")
        claim(tag, "unknown")
      })
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault()
    submit()
  })
  continueLink.addEventListener("click", (event) => {
    event.preventDefault()
    submit()
  })
  pastLink.href = `${wallet}/?welcome-back`
  render("idle", "")
  cyclePlaceholder()
}
