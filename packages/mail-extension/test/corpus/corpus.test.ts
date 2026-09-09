/**
 * What the reader makes of real invoices.
 *
 * A local corpus, never committed: real invoices carry their suppliers' bank details. Drop PDFs
 * into `invoices/` and this reports what each one yields. It asserts nothing about a specific file,
 * because the files differ per machine; what it asserts is the property every invoice must have,
 * which is that a document with figures on it produces candidates at all.
 *
 * Run with `npx vitest run test/corpus` and read the output. Skips when the directory is empty, so
 * a checkout with no corpus stays green.
 */

import { describe, expect, it } from "vitest"
import { readFileSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { candidates, classify, decimal, payoutInBody } from "@obsidion/mail-core"
import { readPdfText } from "../../src/invoice/pdfText"

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), "invoices")

/** What each invoice actually says, where it is known. Beside the PDFs and ignored with them. */
const expectations = (): Record<string, { currency: string; total: string }> => {
  try {
    return JSON.parse(readFileSync(resolve(DIR, "expected.json"), "utf8")) as Record<
      string,
      { currency: string; total: string }
    >
  } catch {
    return {}
  }
}

const files = (): string[] => {
  try {
    return readdirSync(DIR).filter((name) => name.endsWith(".pdf"))
  } catch {
    return []
  }
}

describe.skipIf(files().length === 0)("the local invoice corpus", () => {
  for (const name of files()) {
    it(`reads ${name}`, async () => {
      const out = await readPdfText(new Uint8Array(readFileSync(resolve(DIR, name))))
      const found = candidates(out.text)
      const pick = classify(out.text)
      const payout = payoutInBody(out.text)

      console.log(
        [
          `\n===== ${name}`,
          `${out.pages} page(s), ${out.text.length} chars, unmapped ${JSON.stringify(out.unmapped)}`,
          `figures: ${found.map((c) => `${c.currency} ${decimal(c.cents)}@${c.offset}`).join(", ") || "none"}`,
          `pick: ${pick ? `${pick.currency} ${decimal(pick.cents)} margin ${pick.margin}` : "none"}`,
          `payout: ${JSON.stringify(payout)}`,
          `--- text ---\n${out.text}`,
        ].join("\n"),
      )

      // Finding figures is not reading an invoice. A document whose total is known is asserted
      // against it, because a reader that finds seven figures and offers the subtotal has failed in
      // a way "it produced candidates" cannot see.
      expect(found.length, `${name} yielded no currency figures`).toBeGreaterThan(0)
      const want = expectations()[name]
      if (want) {
        expect(pick, `${name} found figures but picked none`).not.toBeNull()
        expect(
          { currency: pick!.currency, total: decimal(pick!.cents) },
          `${name} picked the wrong total`,
        ).toEqual(want)
      }
    })
  }
})
