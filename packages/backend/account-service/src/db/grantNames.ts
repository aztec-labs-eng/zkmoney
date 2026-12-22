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
import { namehash } from "viem/ens"

import { createPool } from "./pool.js"
import { isRegistrableTag } from "./seed/tagShape.js"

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

function validateNames(names: readonly string[]): void {
  if (names.length === 0) throw new Error("no names supplied")

  const seen = new Set<string>()
  for (const name of names) {
    if (!isRegistrableTag(name)) {
      throw new Error(`invalid name "${name}": expected a canonical lowercase bare name`)
    }
    if (seen.has(name)) throw new Error(`duplicate name "${name}"`)
    seen.add(name)
  }
}

function pipedStdout(): boolean {
  const stdout = fstatSync(1)
  return stdout.isFIFO() || stdout.isSocket()
}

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

async function mintAndDeliver(grants: readonly Grant[], outFd: number | undefined): Promise<void> {
  const pool = createPool()
  const client = await pool.connect()
  try {
    await client.query("BEGIN")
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

function writeStdout(payload: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.on("error", reject)
    process.stdout.write(payload, (error) => (error ? reject(error) : resolve()))
  })
}

function writeFully(fd: number, payload: string): void {
  const bytes = Buffer.from(payload)
  let offset = 0
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset)
    if (written === 0) throw new Error("grant tokens were not fully written")
    offset += written
  }
}

function discardOutput(fd: number, path: string): void {
  try {
    closeSync(fd)
  } catch {}
  try {
    unlinkSync(path)
  } catch {}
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
