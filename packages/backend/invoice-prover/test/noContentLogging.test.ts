/**
 * The service must leave no trace of a message behind, and this is what enforces it.
 *
 * Three checks, because a grep alone is a rule nobody has run and a runtime capture alone misses
 * the log line that only fires on the branch the suite did not take:
 *
 *   - `console` appears nowhere outside `src/logging.ts` and `app.ts`, whose calls are the boot
 *     banner and a startup failure — printed before any request exists;
 *   - no `log()` call site names anything payload-shaped;
 *   - a real request, with the console captured, prints nothing that appears in the message.
 */

import { describe, expect, it, afterEach, vi } from "vitest"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import createApp from "../app.js"
import { header, split } from "../src/witness/oracle.js"
import { withCorpusDns, type CorpusDns } from "./harness/dns.js"
import { fakeProver } from "./harness/fakeProver.js"
import { testConfig } from "./harness/config.js"
import { messageBytes, vector } from "./harness/vectors.js"
import { withServer } from "./harness/withServer.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE = resolve(HERE, "..")

/** Where a `console` call is allowed to live, and why it is allowed there. */
const CONSOLE_ALLOWED = ["src/logging.ts", "app.ts"]

/**
 * Names that would be a message if they were logged. Every one of these has a legitimate home in
 * this package; none of them has one inside a log call.
 */
const PAYLOAD_NAMES = [
  "message",
  "body",
  "subject",
  "header",
  "raw",
  "preimage",
  "tail",
  "canonical",
  "address",
  "amount",
  "reference",
  "domain",
  "witness",
  "signature",
  "payload",
  "sender",
  "candidate",
]

function sourceFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) walk(full)
      else if (full.endsWith(".ts")) out.push(full)
    }
  }
  walk(join(PACKAGE, "src"))
  out.push(join(PACKAGE, "app.ts"))
  return out
}

/** Everything inside `call(` up to its matching `)`. */
function callArguments(source: string, callee: string): string[] {
  const out: string[] = []
  const needle = `${callee}(`
  for (let at = source.indexOf(needle); at >= 0; at = source.indexOf(needle, at + 1)) {
    let depth = 0
    for (let i = at + needle.length - 1; i < source.length; i++) {
      if (source[i] === "(") depth++
      else if (source[i] === ")" && --depth === 0) {
        out.push(source.slice(at + needle.length, i))
        break
      }
    }
  }
  return out
}

/** Drop string literals, keeping only `${...}` from template ones: what is left is code. */
function codeOnly(text: string): string {
  return text
    .replace(/`(?:[^`\\]|\\.)*`/g, (lit) =>
      [...lit.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]).join(" "),
    )
    .replace(/'(?:[^'\\]|\\.)*'/g, " ")
    .replace(/"(?:[^"\\]|\\.)*"/g, " ")
}

describe("no log line reaches for the payload", () => {
  it("keeps console out of every file but the logger and the boot banner", () => {
    const offenders = sourceFiles()
      .filter((file) => /\bconsole\s*\./.test(readFileSync(file, "utf8")))
      .map((file) => relative(PACKAGE, file))
      .filter((file) => !CONSOLE_ALLOWED.includes(file))
    expect(offenders).toEqual([])
  })

  it("names nothing payload-shaped inside a log call", () => {
    const offenders: string[] = []
    for (const file of sourceFiles()) {
      const source = readFileSync(file, "utf8")
      for (const call of [
        ...callArguments(source, "log"),
        ...callArguments(source, "console.log"),
      ]) {
        const code = codeOnly(call).toLowerCase()
        for (const name of PAYLOAD_NAMES) {
          if (new RegExp(`\\b${name}`).test(code)) {
            offenders.push(`${relative(PACKAGE, file)}: log(...) names "${name}"`)
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it("finds the offenders it is looking for", () => {
    // The grep is worthless if it cannot fail, so hand it something that should trip it.
    const code = codeOnly('log("scanned", { subject: msg.subject, from: headers.fromAddress })')
    expect(PAYLOAD_NAMES.filter((n) => new RegExp(`\\b${n}`).test(code.toLowerCase()))).toContain(
      "subject",
    )
    expect(
      codeOnly(callArguments('console.log("Obsidion invoice-prover")', "console.log")[0]!).trim(),
    ).toBe("")
  })
})

describe("a real request prints nothing about the message", () => {
  let dns: CorpusDns | null = null

  afterEach(() => {
    dns?.restore()
    dns = null
    vi.restoreAllMocks()
  })

  /** Distinctive strings out of the message itself, so the check cannot go stale with the fixture. */
  function fragmentsOf(raw: Buffer): string[] {
    const msg = split(raw)!
    const text = raw.toString("latin1")
    const fragments = [
      header(msg.headers, "From")!,
      header(msg.headers, "Subject")!,
      "billing@harbourfreight.example",
      "TC-2026-04417",
      "744.00",
      raw.toString("base64").slice(0, 48),
    ]
    for (let i = 0; i + 40 < msg.body.length; i += Math.ceil(msg.body.length / 12)) {
      fragments.push(msg.body.slice(i, i + 40))
    }
    fragments.push(text.slice(-60))
    return fragments.filter((f) => f.trim().length >= 6)
  }

  it("logs a proof and a refusal without either message showing up", async () => {
    dns = withCorpusDns()
    const printed: string[] = []
    for (const level of ["log", "info", "warn", "error", "debug", "trace"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        printed.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "))
      })
    }

    const proved = messageBytes(vector("invoice-nine-figures"))
    const refused = messageBytes(vector("l-tag"))
    const { app } = createApp(testConfig(), { resolveKey: dns.resolveKey, prover: fakeProver() })

    await withServer(app, async (base) => {
      const send = (raw: Buffer) =>
        fetch(`${base}/prove`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message: raw.toString("base64") }),
        })
      expect((await send(proved)).status).toBe(200)
      expect((await send(refused)).status).toBe(422)
    })

    // Both branches must actually have logged, or the check passes by printing nothing at all.
    expect(printed.join("\n")).toMatch(/proof ms=/)
    expect(printed.join("\n")).toMatch(/refused .*l= tag rejected/)

    const output = printed.join("\n")
    for (const raw of [proved, refused]) {
      for (const fragment of fragmentsOf(raw)) {
        expect(
          output,
          `logged a fragment of the message: ${JSON.stringify(fragment)}`,
        ).not.toContain(fragment)
      }
    }
  })
})
