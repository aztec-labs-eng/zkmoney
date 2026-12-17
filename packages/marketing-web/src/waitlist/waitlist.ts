/** A waitlist page's sign-up form and the joined state it turns into. */
import { emailProblem } from "./email"
import { InvalidEmailError, type List, type Signup } from "./signup"
import copy from "./waitlist.copy"
import { cardPromo } from "../cardPromo"

export interface WaitlistOptions {
  /** The page's `[data-waitlist]` element, which names its list and holds both states. */
  root: HTMLElement
  submit: (signup: Signup) => Promise<void>
  /** The email the visitor joined another list with on this visit, to fill in. */
  recall: () => string | undefined
  remember: (email: string) => void
  /** The page URL. Visible `interest` values start selected; the visitor can change them. */
  href?: string
}

interface Field {
  control: HTMLInputElement | HTMLSelectElement
  error: HTMLElement
  problem: () => string | undefined
}

const LISTS: readonly string[] = ["general", "app", "card", "beta"] satisfies List[]

/** Time for a screen reader to find the joined state before its live text fills in. */
const ANNOUNCE_MS = 150

export function mountWaitlist({ root, submit, recall, remember, href }: WaitlistOptions) {
  const list = root.dataset.waitlist as List
  if (!LISTS.includes(list)) throw new Error(`Unknown waitlist: ${list}`)
  const find = <T extends HTMLElement>(selector: string) => {
    const el = root.querySelector<T>(selector)
    if (!el) throw new Error(`The ${list} waitlist has no ${selector}`)
    return el
  }
  const pitch = find("[data-pitch]")
  const form = find<HTMLFormElement>("[data-form]")
  const email = find<HTMLInputElement>("[data-email]")
  for (const el of root.querySelectorAll<HTMLElement>("[data-card-promo]"))
    el.hidden = !cardPromo
  const region = list === "card" ? find<HTMLSelectElement>("[data-region]") : undefined
  const interests = list === "general" ? find<HTMLElement>("[data-interests]") : undefined
  const interestsError = interests ? find('[data-error="interests"]') : undefined
  const failed = find('[data-error="form"]')
  const button = find<HTMLButtonElement>('button[type="submit"]')
  const join = button.textContent ?? ""
  const followUps = interests
    ? Array.from(
        interests.querySelectorAll<HTMLElement>("[data-interest-option]:not([hidden])"),
      ).map((option) => {
        const value = option.dataset.interestOption!
        const box = option.querySelector<HTMLInputElement>('input[type="checkbox"]')!
        const follow = option.querySelector<HTMLElement>("[data-follow]")!
        const radio = follow.querySelector<HTMLInputElement>('input[type="radio"]')
        const select = follow.querySelector<HTMLSelectElement>("select")
        const textarea = follow.querySelector<HTMLTextAreaElement>("textarea")
        const error = follow.querySelector<HTMLElement>("[data-error]")
        return { value, box, follow, radio, select, textarea, error }
      })
    : []
  const joined = find("[data-joined]")
  const heading = find("[data-joined-title]")
  const body = find("[data-joined-body]")

  const fields: Field[] = [
    {
      control: email,
      error: find('[data-error="email"]'),
      problem: () => {
        const problem = emailProblem(email.value)
        if (problem)
          return problem === "missing" ? copy.errors.emailMissing : copy.errors.emailInvalid
      },
    },
  ]
  if (region)
    fields.push({
      control: region,
      error: find('[data-error="region"]'),
      problem: () => (region.value ? undefined : copy.errors.region),
    })

  const mark = (field: Field, message: string | undefined) => {
    if (message) field.control.setAttribute("aria-invalid", "true")
    else field.control.removeAttribute("aria-invalid")
    field.error.textContent = message ?? ""
  }

  // A field that shows an error clears it as soon as its value is fixed.
  for (const field of fields) {
    const recheck = () => {
      if (field.control.hasAttribute("aria-invalid") && !field.problem()) mark(field, undefined)
    }
    field.control.addEventListener("input", recheck)
    field.control.addEventListener("change", recheck)
  }
  form.addEventListener("input", () => {
    button.textContent = join
  })

  const markInterests = (message: string | undefined) => {
    if (!interests || !interestsError) return
    interests.setAttribute("aria-invalid", String(Boolean(message)))
    interestsError.textContent = message ?? ""
  }
  const syncFollowUps = () => {
    for (const item of followUps) {
      const on = item.box.checked
      item.box.closest(".wl-option")?.classList.toggle("is-on", on)
      item.follow.inert = !on
      if (!on) {
        if (item.radio) item.radio.checked = false
        if (item.select) item.select.value = ""
        if (item.textarea) item.textarea.value = ""
        if (item.error) item.error.textContent = ""
      }
    }
  }
  if (interests) {
    // Native radio grouping gives one answer per question without adding form names that a
    // no-JavaScript submit would put in the URL.
    for (const item of followUps) {
      for (const radio of item.follow.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
        radio.name = `follow-${item.value}`
    }
    interests.addEventListener("change", () => {
      syncFollowUps()
      if (interests.getAttribute("aria-invalid") === "true") markInterests(interestsProblem())
      for (const item of followUps) {
        if (item.error && item.box.checked) item.error.textContent = ""
      }
    })
  }
  syncFollowUps()
  const followUpsProblem = () => {
    let first: (typeof followUps)[number] | undefined
    for (const item of followUps) {
      if (!item.box.checked) {
        if (item.error) item.error.textContent = ""
        continue
      }
      const missing = item.select
        ? !item.select.value
        : item.radio
        ? !item.follow.querySelector('input[type="radio"]:checked')
        : false
      if (item.error) item.error.textContent = missing ? copy.general.follow.pick : ""
      if (missing && !first) first = item
    }
    return first
  }
  const interestsProblem = () => {
    if (!interests) return undefined
    const picked = interests.querySelectorAll('input[type="checkbox"]:checked').length
    return picked > 0 ? undefined : copy.errors.interests
  }

  // A wallet link can ask for one or more visible options. The choices stay editable, unknown
  // values and held promotions are ignored, and no email is ever read from the URL.
  if (interests && href) {
    const requested = new Set(
      (new URL(href).searchParams.get("interest") ?? "")
        .split(",")
        .map((value) => value.trim().toLowerCase()),
    )
    for (const item of followUps) item.box.checked = requested.has(item.value)
    syncFollowUps()
  }

  const known = recall()
  if (known && !email.value) email.value = known

  const showJoined = (address: string) => {
    pitch.hidden = true
    joined.hidden = false
    root.dataset.state = "joined"
    const page = root.ownerDocument.scrollingElement
    if (page) page.scrollTop = 0
    heading.focus({ preventScroll: true })
    // The body is a live region, so it fills in after it shows and a screen reader reads it out.
    setTimeout(() => {
      find("[data-joined-email]").textContent = address
      if (region) find("[data-joined-region]").textContent = region.selectedOptions[0].text
      body.dataset.filled = ""
    }, ANNOUNCE_MS)
  }

  let sending = false
  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    if (sending) return
    failed.textContent = ""
    const invalid = fields.filter((field) => {
      const message = field.problem()
      mark(field, message)
      return message
    })
    const interestMessage = interestsProblem()
    markInterests(interestMessage)
    const missingFollowUp = followUpsProblem()
    if (invalid.length || interestMessage || missingFollowUp) {
      if (invalid.length) invalid[0].control.focus()
      else if (interestMessage)
        interests?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus()
      else {
        const target = missingFollowUp?.select ?? missingFollowUp?.radio
        target?.focus()
      }
      return
    }
    const address = email.value.trim()
    const picked = interests
      ? Array.from(
          interests.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked'),
          (box) => box.value,
        )
      : []
    const answers = interests
      ? Object.fromEntries(
          followUps.flatMap((item) => {
            if (!item.box.checked) return []
            const value =
              item.select?.value ||
              item.follow.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value ||
              item.textarea?.value.trim()
            return value ? [[item.value, value]] : []
          }),
        )
      : undefined
    const signup: Signup =
      list === "card"
        ? { list, email: address, region: region!.value }
        : list === "general"
        ? { list, email: address, interests: picked, answers }
        : { list, email: address }
    sending = true
    try {
      await submit(signup)
    } catch (error) {
      if (error instanceof InvalidEmailError) {
        mark(fields[0], copy.errors.emailInvalid)
        email.focus()
      } else {
        failed.textContent = copy.errors.failed
        button.textContent = copy.errors.retry
      }
      return
    } finally {
      sending = false
    }
    remember(address)
    showJoined(address)
  })
}
