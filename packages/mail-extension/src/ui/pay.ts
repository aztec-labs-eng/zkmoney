/**
 * The payment page, opened from the card's Pay button.
 *
 * It re-verifies rather than taking anything from the card: the card lives in a Gmail tab, and a
 * page that trusted a number handed to it through a URL would be trusting the page it came from.
 * The message id is the only thing that crosses, and it is an identifier, not content.
 */

import { request } from "../background/messages"

const el = (id: string) => document.getElementById(id)!

async function main(): Promise<void> {
  const id = decodeURIComponent(location.hash.replace(/^#/, ""))
  if (!id) return fail("No message.", "This page is opened from an invoice in Gmail.")

  try {
    const verdict = await request({ type: "VERIFY_MESSAGE", id })
    if (!verdict.aligned || !verdict.amount) {
      return fail(
        "This invoice cannot be paid.",
        verdict.signed ? "The signature is not the supplier's own." : verdict.reason,
      )
    }

    el("title").textContent = `Pay ${verdict.amount.currency} ${verdict.amount.value}`
    el("sub").textContent = `Verified: ${verdict.payeeDomain} signed this invoice.`

    const rows = el("rows")
    add(rows, "Payee", verdict.payeeDomain ?? "")
    if (verdict.reference) add(rows, "Reference", verdict.reference)
    add(rows, "Pays to", verdict.iban ? group(verdict.iban) : "a wallet, on claim")
    add(rows, "Signed by", verdict.signingDomain ?? "")
    rows.hidden = false
  } catch (error) {
    fail("Could not read this invoice.", error instanceof Error ? error.message : String(error))
  }
}

function fail(title: string, detail: string): void {
  el("title").textContent = title
  el("sub").textContent = detail
}

function add(list: HTMLElement, label: string, value: string): void {
  const dt = document.createElement("dt")
  dt.textContent = label
  const dd = document.createElement("dd")
  dd.textContent = value
  list.append(dt, dd)
}

/** Groups of four, the way a human checks an account against a bank statement. */
const group = (iban: string): string => iban.replace(/(.{4})(?=.)/g, "$1 ")

void main()
