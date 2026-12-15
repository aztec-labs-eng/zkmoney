/**
 * Store the paylinks offered to past zk.money users.
 *
 *   DATABASE_URL=... ACCOUNT_PAST_USER_LINK_KEY=... pnpm --silent db:import:past-user-links -- --file <file>
 *
 * The file holds one full paylink URL per line; blank lines are skipped. A short link is refused: the
 * service hands out links it cannot resolve, and the wallet reads a full link's note without a node. A URL is a bearer secret: the
 * command stores it encrypted under ACCOUNT_PAST_USER_LINK_KEY, the key the service reads, and never
 * prints one, not even in an error. URLs already stored are left as they are, so the import can run
 * again. Delete the file once the import succeeds.
 */

import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { parseArgs } from "node:util"

import { pastUserLinkKeyFromEnv } from "../config.js"
import { PgPastUserLinkStore } from "../eligibility/PgPastUserLinkStore.js"
import { createPool } from "./pool.js"

// A short link's fragment is its kind and a 16-byte seed (the sdk's encodeLinkFragment). A full
// link's fragment is the link's CBOR, which is longer.
const SHORT_LINK_BYTES = 17

/** Whether `url` carries a full paylink in its fragment. */
function isFullPaylink(url: string): boolean {
  const fragment = new URL(url).hash.slice(1)
  return (
    /^[A-Za-z0-9_-]+$/.test(fragment) &&
    Buffer.from(fragment, "base64url").length > SHORT_LINK_BYTES
  )
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  const { values } = parseArgs({
    args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
    options: { file: { type: "string" } },
  })
  if (!values.file) throw new Error("pass --file <file>")
  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is required")
  const key = pastUserLinkKeyFromEnv()
  if (!key) throw new Error("ACCOUNT_PAST_USER_LINK_KEY is required")

  // pnpm runs the script from the package directory; the path the operator typed is relative to theirs.
  const path = resolve(process.env.INIT_CWD ?? process.cwd(), values.file)
  const urls = readFileSync(path, "utf-8")
    .split(/\r?\n/)
    .flatMap((raw, i) => {
      const line = raw.trim()
      if (!line) return []
      if (!URL.canParse(line)) throw new Error(`${values.file}:${i + 1}: expected a paylink URL`)
      if (!isFullPaylink(line))
        throw new Error(`${values.file}:${i + 1}: expected a full paylink URL, not a short link`)
      return [line]
    })

  const pool = createPool()
  try {
    const added = await new PgPastUserLinkStore(pool, key).importLinks(urls)
    process.stderr.write(`imported ${added} new of ${urls.length} links\n`)
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
