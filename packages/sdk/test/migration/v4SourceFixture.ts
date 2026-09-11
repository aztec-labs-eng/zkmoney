import { execFile, spawn } from "node:child_process"
import { promisify } from "node:util"
import { open, mkdtemp, readFile, writeFile, rename } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Address } from "viem"
import type { FrozenMigrationRuntime } from "../../src/services/FrozenMetadataMigrationSource.js"

/** Test-only IPC to a separately installed source SDK. It never passes source Aztec objects. */
export async function startV4SourceFixture(checkout: string) {
  const git = promisify(execFile)
  for (const [directory, expected] of [
    [checkout, "972bd9b1c5f6dd9da3240d1d3d7c10143e3e8815"],
    [join(checkout, "vendor/oxide"), "a1294664791d86a3b5b3e9a9da30e4140908cbfd"],
  ]) {
    const { stdout } = await git("git", ["-C", directory!, "rev-parse", "HEAD"])
    if (stdout.trim() !== expected) throw new Error(`Source fixture pin mismatch in ${directory}`)
  }
  const dir = await mkdtemp(join(tmpdir(), "metadata-v4-source-"))
  const log = await open(join(dir, "source.log"), "w", 0o600)
  const child = spawn("pnpm", ["exec", "vitest", "run", "test/migration/v4-source.test.ts"], {
    cwd: join(checkout, "packages/sdk"),
    env: { ...process.env, AZTEC_NODE_URL: "http://localhost:8081", MIGRATION_SOURCE_DIR: dir },
    stdio: ["ignore", log.fd, log.fd],
  })
  let spawnError: Error | undefined
  child.on("error", (error) => {
    spawnError = error
  })
  await log.close()
  const read = async (file: string) =>
    JSON.parse(await readFile(join(dir, file), "utf8").catch(() => "null"))
  const wait = async <T>(get: () => Promise<T | undefined>, timeout = 600_000): Promise<T> => {
    const until = Date.now() + timeout
    while (Date.now() < until) {
      if (spawnError) throw spawnError
      if (child.exitCode !== null)
        throw new Error(`Source fixture exited ${child.exitCode}; see ${dir}/source.log`)
      const result = await get()
      if (result !== undefined) return result
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error(`Source fixture timed out; see ${dir}/source.log`)
  }
  let serial = Promise.resolve()
  let id = 0
  const request = (method: string, args: unknown[] = []): Promise<any> => {
    const run = serial.then(async () => {
      const next = ++id
      await writeFile(
        join(dir, "request.tmp"),
        JSON.stringify({ id: next, method, args }, (_key, value) =>
          typeof value === "bigint" ? String(value) : value,
        ),
      )
      await rename(join(dir, "request.tmp"), join(dir, "request.json"))
      if (method === "stop") return
      const response = await wait(async () => {
        const value = await read("response.json")
        return value?.id === next ? value : undefined
      })
      if (response.error) throw new Error(response.error)
      return response.result
    })
    serial = run.then(
      () => {},
      () => {},
    )
    return run
  }
  try {
    const ready = await wait(async () => (await read("ready.json")) ?? undefined)
    const runtime: FrozenMigrationRuntime = {
      identity: ready.identity,
      validate: (asset) => request("validate", [asset]),
      candidates: () => request("candidates"),
      refunded: (selection) => request("refunded", [selection]),
      build: async (...args) => {
        const value = await request("build", args)
        return { ...value, amount: BigInt(value.amount) }
      },
    }
    return {
      runtime,
      asset: ready.asset as Address,
      total: BigInt(ready.total),
      dir,
      rollup: ready.rollup as Address,
      stop: async () => {
        if (child.exitCode !== null) return
        const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()))
        await request("stop")
        const timer = setTimeout(() => child.kill("SIGTERM"), 10_000)
        try {
          await exited
        } finally {
          clearTimeout(timer)
        }
      },
    }
  } catch (error) {
    child.kill("SIGTERM")
    throw error
  }
}
