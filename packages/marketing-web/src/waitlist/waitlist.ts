/** A waitlist page's sign-up form and the joined state it turns into. */
import { emailProblem } from "./email"
import type { List, Signup } from "./signup"
import copy from "./waitlist.copy"

export interface WaitlistOptions {
  /** The page's `[data-waitlist]` element, which names its list and holds both states. */
  root: HTMLElement
  submit: (signup: Signup) => Promise<void>
  /** The email the visitor joined another list with on this visit, to fill in. */
  recall: () => string | undefined
  remember: (email: string) => void
}

interface Field {
  control: HTMLInputElement | HTMLSelectElement
  error: HTMLElement
  problem: () => string | undefined
}

const LISTS: readonly string[] = ["app", "card", "beta"] satisfies List[]

/** Time for a screen reader to find the joined state before its live text fills in. */
const ANNOUNCE_MS = 150

export function mountWaitlist({ root, submit, recall, remember }: WaitlistOptions) {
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
  const region = list === "card" ? find<HTMLSelectElement>("[data-region]") : undefined
  const failed = find('[data-error="form"]')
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
    if (invalid.length) {
      invalid[0].control.focus()
      return
    }
    const address = email.value.trim()
    const signup: Signup =
      list === "card" ? { list, email: address, region: region!.value } : { list, email: address }
    sending = true
    try {
      await submit(signup)
    } catch {
      failed.textContent = copy.errors.failed
      return
    } finally {
      sending = false
    }
    remember(address)
    showJoined(address)
  })
}
