/**
 * Measures DKIM over a directory of real .eml files a human exported from their own mailbox.
 *
 * Reports four numbers, kept apart on purpose:
 *   1. raw pass rate, on the bytes as exported
 *   2. pass rate after transport-damage repair
 *   3. how many failed only because the DNS selector is gone
 *   4. how many passing messages have no signature aligned with From
 *
 * The fourth is the headline. A valid signature from an ESP over someone else's From proves the ESP
 * relayed the mail, not that the domain sent it. If that number is large, "verified sender" is not a
 * claim this product can make, whatever the other three say.
 *
 * Usage:
 *   node test/measure.ts <dir-of-eml> [options]
 *
 *   --keys <file>   Use a static key map instead of DNS (auto-detected as keys.json in <dir>)
 *   --offline       Resolve nothing; every selector reads as missing
 *   --at <unix>     Evaluate signature expiry at this time rather than now
 *   --json          Emit the full result as JSON
 *   --verbose       List every message that does not pass
 */

import { readFileSync, readdirSync, statSync } from "node:fs"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { verifyMessage, type VerifyResult } from "./lib/dkim.ts"
import { parseMessage, toOctets } from "./lib/message.ts"
import {
  cached,
  dnsResolver,
  offlineResolver,
  staticResolver,
  type Resolver,
} from "./lib/resolver.ts"
import { sanitizeLadder } from "./lib/sanitize.ts"

const CONCURRENCY = 8

type Outcome = "pass" | "no-signature" | "key-unavailable" | "fail"

type Measured = {
  file: string
  outcome: Outcome
  rawPass: boolean
  /** Transform that first made a raw failure pass, when one did. */
  recoveredBy: string | null
  result: VerifyResult
}

function findEml(target: string): string[] {
  if (statSync(target).isFile()) return [target]
  const out: string[] = []
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const path = join(target, entry.name)
    if (entry.isDirectory()) out.push(...findEml(path))
    else if (/\.(eml|mime|msg\.txt)$/i.test(entry.name)) out.push(path)
  }
  return out.sort()
}

async function measureOne(path: string, resolver: Resolver, at: number): Promise<Measured> {
  const raw = toOctets(readFileSync(path))
  const rawResult = await verifyMessage(parseMessage(raw), resolver, at)

  let result = rawResult
  let recoveredBy: string | null = null
  if (!rawResult.cryptoPass) {
    for (const step of sanitizeLadder(raw)) {
      const repaired = await verifyMessage(parseMessage(step.raw), resolver, at)
      // Keep the best rung reached, so a repair that fixes the key bucket still counts.
      if (repaired.cryptoPass || (repaired.keyUnavailableOnly && !result.keyUnavailableOnly)) {
        result = repaired
        if (repaired.cryptoPass) {
          recoveredBy = step.transform.name
          break
        }
      }
    }
  }

  const outcome: Outcome = result.cryptoPass
    ? "pass"
    : result.signatures.length === 0
    ? "no-signature"
    : result.keyUnavailableOnly
    ? "key-unavailable"
    : "fail"

  return { file: path, outcome, rawPass: rawResult.cryptoPass, recoveredBy, result }
}

async function measureAll(paths: string[], resolver: Resolver, at: number): Promise<Measured[]> {
  const results: Measured[] = new Array(paths.length)
  let next = 0
  const workers = Array.from({ length: Math.min(CONCURRENCY, paths.length) }, async () => {
    for (let i = next++; i < paths.length; i = next++) {
      results[i] = await measureOne(paths[i], resolver, at)
    }
  })
  await Promise.all(workers)
  return results
}

function pct(n: number, of: number): string {
  return of === 0 ? "n/a" : `${((n / of) * 100).toFixed(1)}%`
}

function tally<T>(items: T[], key: (item: T) => string | null): [string, number][] {
  const counts = new Map<string, number>()
  for (const item of items) {
    const k = key(item)
    if (k === null) continue
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])
}

function report(measured: Measured[]): void {
  const total = measured.length
  const passing = measured.filter((m) => m.outcome === "pass")
  const rawPass = measured.filter((m) => m.rawPass)
  const recovered = measured.filter((m) => !m.rawPass && m.outcome === "pass")
  const keyGone = measured.filter((m) => m.outcome === "key-unavailable")
  const unsigned = measured.filter((m) => m.outcome === "no-signature")
  const failed = measured.filter((m) => m.outcome === "fail")

  // Alignment, over messages that actually pass. A message counts as aligned when any sound
  // signature is aligned, which is how a message carrying both an ESP and a domain signature works.
  const alignedMessages = passing.filter((m) =>
    m.result.signatures.some((s) => s.cryptoValid && s.alignment?.aligned),
  )
  const unalignedMessages = passing.filter(
    (m) => !m.result.signatures.some((s) => s.cryptoValid && s.alignment?.aligned),
  )
  const validSignatures = passing.flatMap((m) => m.result.signatures.filter((s) => s.cryptoValid))
  const unalignedSignatures = validSignatures.filter((s) => s.alignment && !s.alignment.aligned)

  const line = "=".repeat(78)
  console.log(`\n${line}`)
  console.log('  HEADLINE: can this product say "verified sender"?')
  console.log(line)
  console.log(
    `\n  ${unalignedMessages.length} of ${passing.length} passing messages ` +
      `(${pct(unalignedMessages.length, passing.length)}) have NO signature aligned with From.`,
  )
  console.log("  For those, a valid signature proves a relay handled the mail, not who sent it.")
  console.log(
    `\n  Signature level: ${unalignedSignatures.length} of ${validSignatures.length} valid ` +
      `signatures (${pct(unalignedSignatures.length, validSignatures.length)}) have d= unaligned.`,
  )
  console.log(`\n${line}\n`)

  console.log(`Corpus: ${total} message(s)\n`)
  console.log(
    "  1. Raw pass rate                  " +
      `${rawPass.length}/${total}`.padEnd(12) +
      pct(rawPass.length, total),
  )
  console.log(
    "  2. Pass rate after sanitisation   " +
      `${passing.length}/${total}`.padEnd(12) +
      pct(passing.length, total) +
      `   (+${recovered.length} recovered)`,
  )
  console.log(
    "  3. Failed only on a missing key   " +
      `${keyGone.length}/${total}`.padEnd(12) +
      pct(keyGone.length, total),
  )
  console.log(
    "  4. Passing but unaligned d=       " +
      `${unalignedMessages.length}/${total}`.padEnd(12) +
      pct(unalignedMessages.length, total),
  )

  console.log(`\nBreakdown`)
  console.log(`  pass             ${passing.length}`)
  console.log(
    `  key unavailable  ${keyGone.length}   (selector rotated away or revoked, body hash still intact)`,
  )
  console.log(`  unsigned         ${unsigned.length}   (no DKIM-Signature at all)`)
  console.log(`  failed           ${failed.length}`)

  if (recovered.length > 0) {
    console.log(`\nRecovered by repair`)
    for (const [name, count] of tally(recovered, (m) => m.recoveredBy)) {
      console.log(`  ${name.padEnd(28)} ${count}`)
    }
  }

  const unalignedDomains = tally(
    unalignedSignatures,
    (s) => `${s.domain} -> ${s.alignment?.fromDomain}`,
  )
  if (unalignedDomains.length > 0) {
    console.log(`\nUnaligned signing domains (top 15)`)
    for (const [pair, count] of unalignedDomains.slice(0, 15)) {
      console.log(`  ${pair.padEnd(52)} ${count}`)
    }
  }

  const failReasons = new Map<string, number>()
  for (const m of failed) {
    for (const f of new Set([
      ...m.result.failures,
      ...m.result.signatures.flatMap((s) => s.failures),
    ])) {
      failReasons.set(f, (failReasons.get(f) ?? 0) + 1)
    }
  }
  if (failReasons.size > 0) {
    console.log(`\nFailure reasons (messages may carry several)`)
    for (const [reason, count] of [...failReasons.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${reason.padEnd(28)} ${count}`)
    }
  }

  // Why an otherwise sound message still cannot be attributed to its sender.
  const blocked = passing.filter((m) => !m.result.verifiedSender)
  if (blocked.length > 0) {
    const why = new Map<string, number>()
    for (const m of blocked) {
      const sound = m.result.signatures.filter((s) => s.cryptoValid)
      for (const f of new Set(sound.flatMap((s) => s.failures).concat(m.result.failures))) {
        why.set(f, (why.get(f) ?? 0) + 1)
      }
    }
    console.log(`\nPassing but not a verified sender: ${blocked.length}`)
    for (const [reason, count] of [...why.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${reason.padEnd(28)} ${count}`)
    }
  }

  const freemail = passing.filter((m) => m.result.bindingScope === "address")
  console.log(`\nVerified senders: ${passing.filter((m) => m.result.verifiedSender).length}`)
  console.log(
    `  of which freemail (must bind the full address, not the domain): ${freemail.length}`,
  )
  console.log()
}

function verbose(measured: Measured[]): void {
  const bad = measured.filter((m) => m.outcome !== "pass" || !m.result.verifiedSender)
  if (bad.length === 0) return
  console.log("Messages that do not yield a verified sender\n")
  for (const m of bad) {
    const reasons = new Set([
      ...m.result.failures,
      ...m.result.signatures.flatMap((s) => s.failures),
    ])
    const domains = m.result.signatures.map((s) => s.domain).join(",") || "-"
    console.log(
      `  ${m.outcome.padEnd(16)} from=${(m.result.fromDomain ?? "-").padEnd(28)} d=${domains}`,
    )
    console.log(`    ${m.file}`)
    console.log(`    ${[...reasons].join(", ") || "none"}`)
  }
  console.log()
}

function flagValue(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i === -1 ? undefined : process.argv[i + 1]
}

async function main(): Promise<void> {
  const target = process.argv[2]
  if (!target || target.startsWith("--")) {
    console.error(
      "usage: node test/measure.ts <dir-of-eml> [--keys f] [--offline] [--at unix] [--json] [--verbose]",
    )
    process.exit(2)
  }
  if (!existsSync(target)) {
    console.error(`no such path: ${target}`)
    process.exit(2)
  }

  const at = Number(flagValue("--at") ?? Math.floor(Date.now() / 1000))
  const explicitKeys = flagValue("--keys")
  const impliedKeys = statSync(target).isDirectory() ? join(target, "keys.json") : null
  const keysFile =
    explicitKeys ?? (impliedKeys && existsSync(impliedKeys) ? impliedKeys : undefined)

  let resolver: Resolver
  if (process.argv.includes("--offline")) resolver = offlineResolver()
  else if (keysFile) {
    const records = (
      JSON.parse(readFileSync(keysFile, "utf8")) as { records: Record<string, string> }
    ).records
    resolver = staticResolver(records)
    if (!process.argv.includes("--json")) console.error(`using static keys from ${keysFile}`)
  } else resolver = cached(dnsResolver())

  const paths = findEml(target)
  if (paths.length === 0) {
    console.error(`no .eml files under ${target}. See test/README.md for how to export them.`)
    process.exit(2)
  }

  const measured = await measureAll(paths, resolver, at)

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ at, total: measured.length, messages: measured }, null, 2))
    return
  }
  report(measured)
  if (process.argv.includes("--verbose")) verbose(measured)
}

await main()
