import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { parseArgs } from "node:util"

import { pastUserLinkKeyFromEnv } from "../config.js"
import { PgPastUserLinkStore } from "../eligibility/PgPastUserLinkStore.js"
import { createPool } from "./pool.js"

const SHORT_LINK_BYTES = 17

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
