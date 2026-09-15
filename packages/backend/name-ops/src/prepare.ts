import { createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { requireCanonicalBareName } from "./names.js"
import {
  DEPLOYED_TARGETS,
  type DeployedTarget,
  parseInvocation,
  parseSourceBatch,
} from "./schema.js"

interface Arguments {
  batch: string
  target: DeployedTarget
  sourceSha: string
  runId: string
  actor: string
  outputDir: string
  expectedOperation?: string
}

function argumentsFrom(argv: readonly string[]): Arguments {
  if (argv[0] === "--") argv = argv.slice(1)
  const allowed = new Set([
    "batch",
    "target",
    "source-sha",
    "run-id",
    "actor",
    "output-dir",
    "expected-operation",
  ])
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]
    const value = argv[index + 1]
    if (!key?.startsWith("--") || value === undefined) throw new Error("prepare arguments must be --key value pairs")
    const name = key.slice(2)
    if (!allowed.has(name) || values.has(name)) throw new Error("prepare received an unknown or duplicate argument")
    values.set(name, value)
  }
  const required = (key: string): string => {
    const value = values.get(key)
    if (!value) throw new Error(`prepare is missing --${key}`)
    return value
  }
  const target = required("target")
  if (!DEPLOYED_TARGETS.includes(target as DeployedTarget)) throw new Error("prepare target must be staging or prod")
  return {
    batch: required("batch"),
    target: target as DeployedTarget,
    sourceSha: required("source-sha"),
    runId: required("run-id"),
    actor: required("actor"),
    outputDir: required("output-dir"),
    expectedOperation: values.get("expected-operation"),
  }
}

function writeJson(path: string, value: unknown, mode?: number): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, mode === undefined ? undefined : { mode })
}

function main(): void {
  const args = argumentsFrom(process.argv.slice(2))
  const invocationDir = process.env.INIT_CWD ?? process.cwd()
  const batchBytes = readFileSync(resolve(invocationDir, args.batch))
  const batch = parseSourceBatch(JSON.parse(batchBytes.toString("utf8")))
  if (args.expectedOperation && batch.operation !== args.expectedOperation) {
    throw new Error("source batch operation does not match the dispatched workflow operation")
  }
  if (batch.target !== args.target && batch.target !== "all") {
    throw new Error("source batch target does not match the dispatched target")
  }
  if (batch.operation !== "blocklist.add" && batch.target === "all") {
    throw new Error("grant batches must target exactly one deployment")
  }
  for (const item of batch.items) requireCanonicalBareName(item.name)

  const sourceSha256 = createHash("sha256").update(batchBytes).digest("hex")
  const common = {
    schemaVersion: 1 as const,
    batchId: batch.batchId,
    target: args.target,
    operation: batch.operation,
    sourceSha: args.sourceSha,
    batchSha256: sourceSha256,
    runId: args.runId,
    actor: args.actor,
  }
  let invocation: Record<string, unknown>
  let tokenBundle: Record<string, unknown> | undefined
  if (batch.operation === "grants.add") {
    const grants = batch.items.map((item) => {
      const id = randomUUID()
      const token = randomBytes(32).toString("base64url")
      const tokenHash = `0x${createHash("sha256").update(token, "utf8").digest("hex")}`
      return { id, name: item.name, token, tokenHash }
    })
    invocation = {
      ...common,
      items: grants.map(({ id, name, tokenHash }) => ({ id, name, tokenHash })),
    }
    tokenBundle = {
      schemaVersion: 1,
      batchId: batch.batchId,
      target: args.target,
      generatedAt: new Date().toISOString(),
      grants: grants.map(({ id, name, token }) => ({ id, name, token })),
    }
  } else {
    invocation = { ...common, items: batch.items }
  }
  parseInvocation(invocation)

  const reasonCounts =
    batch.operation === "blocklist.add"
      ? Object.fromEntries(
          [...new Set(batch.items.map((item) => item.reason))]
            .sort()
            .map((reason) => [reason, batch.items.filter((item) => item.reason === reason).length]),
        )
      : undefined
  const summary = {
    schemaVersion: 1,
    batchId: batch.batchId,
    target: args.target,
    operation: batch.operation,
    itemCount: batch.items.length,
    sourceSha256,
    ...(reasonCounts ? { reasonCounts } : {}),
  }

  const outputDir = resolve(invocationDir, args.outputDir)
  mkdirSync(outputDir, { recursive: true })
  for (const filename of ["invoke.json", "summary.json", "token-bundle.json", "token-bundle.json.age"]) {
    rmSync(resolve(outputDir, filename), { force: true })
  }
  writeJson(resolve(outputDir, "invoke.json"), invocation)
  writeJson(resolve(outputDir, "summary.json"), summary)
  if (tokenBundle) writeJson(resolve(outputDir, "token-bundle.json"), tokenBundle, 0o600)
  process.stdout.write(`${JSON.stringify(summary)}\n`)
}

main()
