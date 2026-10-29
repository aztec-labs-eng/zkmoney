import assert from "node:assert/strict"
import { test } from "node:test"
import { quarantineErrors } from "../src/quarantine.mjs"

const entry = { regex: "claims", github: ["dbanks12"], expires: "2026-11-30" }

test("a quarantine entry is valid until the end of its expiry date", () => {
  assert.deepEqual(quarantineErrors([entry], "2026-11-30"), [])
  assert.deepEqual(quarantineErrors([entry], "2026-12-01"), [
    '"claims": quarantine expired on 2026-11-30; fix or remove the test, then delete the entry',
  ])
})

test("a quarantine entry needs GitHub owners, an expiry date and valid regexes", () => {
  assert.deepEqual(
    quarantineErrors([{ regex: "(", error_regex: "[", github: [], expires: "soon" }], "2026-10-29"),
    [
      '"(": regex is not a valid regex: Invalid regular expression: /(/: Unterminated group',
      '"(": error_regex is not a valid regex: Invalid regular expression: /[/: Unterminated character class',
      '"(": list at least one GitHub login under github',
      '"(": set expires to a YYYY-MM-DD date',
    ],
  )
})
