/**
 * Create name-bound grant tokens in the account-service database.
 *
 *   DATABASE_URL=... ENS_DOMAIN=zk.money pnpm --silent db:grant:names -- --name alice --out grants.json
 *   DATABASE_URL=... ENS_DOMAIN=zk.money pnpm --silent db:grant:names -- --csv names.csv --out grants.json
 *
 * CSV input must contain one `name` column. Only token hashes are stored, so the emitted JSON is
 * the sole copy of the bearer tokens. `--out` creates the file 0600 and exclusively BEFORE any
 * grant exists, because a grant whose token cannot be delivered still holds its name. Without
 * `--out` the tokens may only go to a pipe: a terminal keeps them in scrollback and a shell
 * redirect creates the file at the caller's umask.
 */

import { createHash, randomBytes } from "node:crypto"
import {
  closeSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import { namehash, normalize } from "viem/ens"

import { createPool } from "./pool.js"

const TAG_SHAPE = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/

interface Grant {
  name: string
  grantToken: string
  nameHash: string
  tokenHash: string
}

function usage(): string {
  return `Usage:
  pnpm --silent db:grant:names -- --name <bare-name> [--out <path>]
  pnpm --silent db:grant:names -- --csv <one-column-csv> [--out <path>]

Options:
  --out   write the grants JSON to a new 0600 file; required unless stdout is a pipe

Required environment:
  DATABASE_URL  account-service Postgres connection string
  ENS_DOMAIN    wire domain, for example zk.money or oxidestaging.eth
`
}

/** pnpm runs the script from the package directory; paths the operator typed are relative to theirs. */
function fromInvocationDirectory(path: string): string {
  return resolve(process.env.INIT_CWD ?? process.env.PWD ?? process.cwd(), path)
}

function namesFromCsv(path: string): string[] {
  const [header, ...rows] = readFileSync(fromInvocationDirectory(path), "utf8")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)

  if (header !== "name") {
    throw new Error(`${path}: expected a single CSV column headed "name"`)
  }

  return rows.filter((row) => row !== "")
}

function isEnsNormalized(name: string): boolean {
  try {
    return normalize(name) === name
  } catch {
    return false
  }
}

function validateNames(names: readonly string[]): void {
  if (names.length === 0) throw new Error("no names supplied")

  const seen = new Set<string>()
  for (const name of names) {
    const hasCanonicalShape =
      name === name.trim() && name.length <= MAX_TAG_LENGTH && TAG_SHAPE.test(name)

    if (!hasCanonicalShape || !isEnsNormalized(name)) {
      throw new Error(`invalid name "${name}": expected a canonical lowercase bare name`)
    }
    if (seen.has(name)) throw new Error(`duplicate name "${name}"`)
    seen.add(name)
  }
}

/** Tokens may only be handed to a consumer that owns their protection, never to a file the shell made. */
function pipedStdout(): boolean {
  const stdout = fstatSync(1)
  return stdout.isFIFO() || stdout.isSocket()
}

/** Creates the output file empty, 0600 and exclusively, so delivery is settled before the mint. */
function reserveOutput(path: string): number {
  try {
    return openSync(path, "wx", 0o600)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    throw new Error(
      code === "EEXIST" ? `refusing to overwrite ${path}` : `cannot write ${path}: ${code}`,
    )
  }
}

function prepareGrant(name: string, ensDomain: string): Grant {
  const grantToken = randomBytes(32).toString("base64url")
  return {
    name,
    grantToken,
    nameHash: namehash(`${name}.${ensDomain}`).slice(2),
    tokenHash: createHash("sha256").update(grantToken, "utf8").digest("hex"),
  }
}

/**
 * Mints the grants and hands over their tokens in one transaction: the rows commit only once
 * delivery has succeeded, so a write that fails leaves no grant holding a name whose token nobody
 * has. A crash between delivery and commit loses the grant instead, which is the harmless way round.
 */
async function mintAndDeliver(grants: readonly Grant[], outFd: number | undefined): Promise<void> {
  const pool = createPool()
  const client = await pool.connect()
  try {
    await client.query("BEGIN")
    // RETURNING has no ordering, so the ids come back keyed by token hash.
    const result = await client.query<{ id: string; token_hash: string }>(
      `INSERT INTO name_grants (token_hash, name_hash)
       SELECT decode(input.token_hash, 'hex'), decode(input.name_hash, 'hex')
       FROM unnest($1::text[], $2::text[]) AS input(token_hash, name_hash)
       RETURNING id, encode(token_hash, 'hex') AS token_hash`,
      [grants.map((grant) => grant.tokenHash), grants.map((grant) => grant.nameHash)],
    )
    await deliver(grants, new Map(result.rows.map((row) => [row.token_hash, row.id])), outFd)
    await client.query("COMMIT")
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {})
    throw error
  } finally {
    client.release()
    await pool.end()
  }
}

/** id revokes the grant without the token; nameHash is what the revocation query keys on. */
async function deliver(
  grants: readonly Grant[],
  ids: Map<string, string>,
  outFd: number | undefined,
): Promise<void> {
  const output = grants.map(({ name, grantToken, tokenHash, nameHash }) => ({
    id: ids.get(tokenHash),
    name,
    grantToken,
    nameHash,
  }))
  const payload = `${JSON.stringify({ grants: output }, null, 2)}\n`
  if (outFd === undefined) {
    await writeStdout(payload)
    return
  }
  writeFully(outFd, payload)
  fsyncSync(outFd)
  closeSync(outFd)
}

/**
 * Resolves once the kernel holds the whole payload, and rejects on a broken pipe, so the caller
 * learns the outcome while it can still roll the grants back. A pipe accepts one buffer at a time,
 * and a fire-and-forget write would report neither the backpressure nor the failure in time.
 */
function writeStdout(payload: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // The listener stays attached: stdout re-emits the failure after the callback has reported it,
    // and an unhandled `error` there takes the process down with a stack dump mid-rollback.
    process.stdout.on("error", reject)
    process.stdout.write(payload, (error) => (error ? reject(error) : resolve()))
  })
}

/** writeSync accepts as many bytes as it likes; the count is what says the payload is out. */
function writeFully(fd: number, payload: string): void {
  const bytes = Buffer.from(payload)
  let offset = 0
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset)
    if (written === 0) throw new Error("grant tokens were not fully written")
    offset += written
  }
}

/** Drops the reserved file after a failed run; its fd may or may not still be open. */
function discardOutput(fd: number, path: string): void {
  try {
    closeSync(fd)
  } catch {
    // already closed by deliver
  }
  try {
    unlinkSync(path)
  } catch {
    // never created
  }
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  const { values } = parseArgs({
    args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
    options: {
      name: { type: "string" },
      csv: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) {
    process.stdout.write(usage())
    return
  }
  if (values.name && values.csv) throw new Error("pass --name or --csv, not both")

  const outPath = values.out ? fromInvocationDirectory(values.out) : undefined
  if (!outPath && !pipedStdout()) {
    throw new Error("pass --out <path>, or pipe stdout into something that protects the tokens")
  }

  let names: string[]
  if (values.name) {
    names = [values.name]
  } else if (values.csv) {
    names = namesFromCsv(values.csv)
  } else {
    throw new Error("pass either --name or --csv")
  }
  validateNames(names)

  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is required")
  const ensDomain = process.env.ENS_DOMAIN?.trim()
  if (!ensDomain) throw new Error("ENS_DOMAIN is required")

  // The destination is reserved before the grants exist, so a missing directory, a taken path or an
  // unwritable one fails while there is still nothing to lose.
  const outFd = outPath === undefined ? undefined : reserveOutput(outPath)

  const grants = names.map((name) => prepareGrant(name, ensDomain))
  try {
    await mintAndDeliver(grants, outFd)
  } catch (error) {
    if (outFd !== undefined && outPath !== undefined) discardOutput(outFd, outPath)
    throw error
  }
  if (outPath !== undefined) {
    process.stderr.write(`wrote ${grants.length} grant token(s) to ${outPath}\n`)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
