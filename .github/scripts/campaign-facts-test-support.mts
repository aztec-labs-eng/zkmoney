// Shared fixtures for the campaign facts helper tests: a scratch root with fake executables first
// on PATH, removed when the file's tests finish.
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after } from "node:test"

const scratch: string[] = []
after(() => {
  for (const root of scratch) rmSync(root, { recursive: true, force: true })
})

export function sandbox(variables: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "campaign-facts-"))
  scratch.push(root)
  const bin = join(root, "bin")
  mkdirSync(bin)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    AWS_REGION: "us-east-1",
    CALLS: join(root, "calls"),
    ...variables,
  }
  const fake = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  const calls = () =>
    existsSync(env.CALLS!) ? readFileSync(env.CALLS!, "utf8").trim().split("\n") : []
  return { root, env, fake, calls }
}

export const sh = (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) =>
  spawnSync("bash", [command, ...args], { cwd, env, encoding: "utf8" })

/** Runs an in-process helper under a sandbox's environment, restoring the real one afterwards. */
export async function withEnv<T>(env: NodeJS.ProcessEnv, run: () => T | Promise<T>): Promise<T> {
  const previous = { ...process.env }
  Object.assign(process.env, env)
  try {
    return await run()
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]
    Object.assign(process.env, previous)
  }
}
