/**
 * Published DKIM records from a file, for a harness whose signing key is in no DNS.
 *
 * The extension's corpus key is minted locally, so a message it signed can only verify here if
 * this service reads the same records the extension's own harness publishes. Test mode only; a
 * deployed prover resolves over DNS or refuses.
 */

import { readFileSync } from "node:fs"

import { parseKeyRecord, type KeyLookup } from "../witness/oracle.js"

interface RecordsFile {
  records: Record<string, string>
}

export function recordsLookup(path: string): KeyLookup {
  const { records } = JSON.parse(readFileSync(path, "utf8")) as RecordsFile
  return async (selector, domain) => {
    const text = records[`${selector}._domainkey.${domain}`]
    if (text === undefined) return { status: "no-record", reason: "not in the records file" }
    const parsed = parseKeyRecord(text)
    return "record" in parsed
      ? { status: "found", records: [parsed.record], dnssecValidated: false }
      : { status: "malformed", reason: parsed.reason }
  }
}
