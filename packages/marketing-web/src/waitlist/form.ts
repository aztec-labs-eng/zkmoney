/** The waitlist form: it checks the email, sends it once and shows the outcome in place. */
import type { JoinResult } from "./join"
import { looksLikeEmail } from "./join"
import copy from "./waitlist.copy"

export interface JoinFormOptions {
  /** The page's `[data-join]` form. */
  form: HTMLFormElement
  /** The `[data-joined]` message that replaces the form. */
  joined: HTMLElement
  /** The `[data-join-closing]` section that asks the person to join, which goes once they have. */
  closing: HTMLElement
  submit: (email: string, website: string) => Promise<JoinResult>
}

export function mountJoinForm({ form, joined, closing, submit }: JoinFormOptions): void {
  const fields = form.querySelector<HTMLFieldSetElement>("[data-join-fields]")!
  const email = form.querySelector<HTMLInputElement>('input[name="email"]')!
  const trap = form.querySelector<HTMLInputElement>('input[name="website"]')!
  const button = form.querySelector<HTMLButtonElement>("[data-join-button]")!
  const error = form.querySelector<HTMLElement>("[data-join-error]")!
  const note = form.querySelector<HTMLElement>("[data-join-note]")!

  // The error takes the note's place. Only a refused address marks the field invalid.
  const showError = (text: string, invalid = false) => {
    error.textContent = text
    note.hidden = text !== ""
    email.setAttribute("aria-invalid", String(invalid))
  }

  // The form needs a script, so it stays disabled until this runs.
  fields.disabled = false

  email.addEventListener("input", () => showError(""))

  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    if (button.disabled) return
    const address = email.value.trim()
    if (!looksLikeEmail(address)) {
      showError(copy.form.invalid, true)
      email.focus()
      return
    }
    showError("")
    button.disabled = true
    button.textContent = copy.form.joining
    const result = await submit(address, trap.value)
    if (result === "joined") {
      form.hidden = true
      closing.hidden = true
      joined.hidden = false
      joined.focus()
      return
    }
    button.disabled = false
    button.textContent = copy.form.join
    if (result === "invalid") showError(copy.form.invalid, true)
    else showError(copy.form.failed)
    email.focus()
  })
}
