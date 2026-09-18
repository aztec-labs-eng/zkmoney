import { spawn, type ChildProcess } from "node:child_process"
import { appendFileSync, closeSync, openSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { createInterface } from "node:readline"
import type { Readable } from "node:stream"
import type { RunConfig } from "./config.js"

export type ManagedProcess = {
  label: string
  child: ChildProcess
  done: Promise<number>
  log: string
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Bright ANSI colours remain legible in both dark and light CI log viewers. The label hash keeps
// a suite's colour stable across runs without coupling the runner to any CI provider.
const labelColors = [91, 92, 93, 94, 95, 96] as const

function logPrefix(label: string) {
  if ("NO_COLOR" in process.env) return `[${label}]`
  const hash = [...label].reduce((value, character) => value + character.charCodeAt(0), 0)
  return `\u001b[${labelColors[hash % labelColors.length]}m[${label}]\u001b[0m`
}

function stopGroup(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  if (!child.pid) return
  try {
    process.kill(-child.pid, signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
  }
}

function capture(stream: Readable, label: string, fd: number) {
  stream.on("data", (chunk) => appendFileSync(fd, chunk))
  const prefix = logPrefix(label)
  createInterface({ input: stream, crlfDelay: Infinity }).on("line", (line) =>
    console.log(`${prefix} ${line}`),
  )
}

export class ProcessManager {
  private children = new Set<ManagedProcess>()

  constructor(private config: RunConfig, private signal: AbortSignal) {
    signal.addEventListener("abort", () => void this.stopAll().catch(console.error), { once: true })
  }

  start(
    label: string,
    args: string[],
    extraEnv: NodeJS.ProcessEnv = {},
    liveOutput = false,
  ): ManagedProcess {
    this.signal.throwIfAborted()
    const log = resolve(this.config.resultsDir, `${label}.log`)
    const fd = openSync(log, "a", 0o600)
    const child = spawn("pnpm", args, {
      cwd: this.config.root,
      detached: true,
      env: { ...this.config.childEnv, ...extraEnv },
      stdio: liveOutput ? ["ignore", "pipe", "pipe"] : ["ignore", fd, fd],
    })
    if (liveOutput) {
      capture(child.stdout!, label, fd)
      capture(child.stderr!, label, fd)
      child.once("close", () => closeSync(fd))
    } else {
      closeSync(fd)
    }

    const done = new Promise<number>((resolve, reject) => {
      child.once("error", reject)
      // A completed launcher can leave a background service holding its inherited stdout pipe.
      // The command is done when it exits; waiting for every descendant to close that pipe can
      // strand the runner after a successful setup. Log capture closes independently above.
      child.once("exit", (code) => resolve(code ?? 1))
    })
    done.catch(() => {})
    const managed = { label, child, done, log }
    this.children.add(managed)
    done.finally(() => this.children.delete(managed)).catch(() => {})
    return managed
  }

  async run(
    label: string,
    args: string[],
    extraEnv: NodeJS.ProcessEnv,
    timeoutMs: number,
    liveOutput = false,
  ) {
    const managed = this.start(label, args, extraEnv, liveOutput)
    await this.wait(managed, timeoutMs)
  }

  runLive(label: string, args: string[], extraEnv: NodeJS.ProcessEnv, timeoutMs: number) {
    return this.run(label, args, extraEnv, timeoutMs, true)
  }

  async wait(managed: ManagedProcess, timeoutMs: number) {
    let timer: NodeJS.Timeout | undefined
    let onAbort: () => void
    const interrupted = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${managed.label} exceeded its timeout`)),
        timeoutMs,
      )
      onAbort = () => reject(this.signal.reason)
      this.signal.addEventListener("abort", onAbort, { once: true })
      if (this.signal.aborted) onAbort()
    })
    try {
      const code = await Promise.race([managed.done, interrupted])
      this.signal.throwIfAborted()
      if (code !== 0) throw new Error(`${managed.label} exited ${code}`)
    } catch (error) {
      stopGroup(managed.child)
      await Promise.race([managed.done.catch(() => {}), delay(5000)])
      stopGroup(managed.child, "SIGKILL")
      const tail = readFileSync(managed.log, "utf8").split("\n").slice(-35).join("\n")
      if (tail) console.error(tail)
      throw new Error(`${error}; full log: ${managed.log}`)
    } finally {
      clearTimeout(timer)
      this.signal.removeEventListener("abort", onAbort!)
    }
  }

  async stopAll() {
    const running = [...this.children]
    for (const { child } of running) stopGroup(child)
    await Promise.race([Promise.allSettled(running.map(({ done }) => done)), delay(2000)])
    for (const { child } of running) stopGroup(child, "SIGKILL")
  }
}

export async function runSandboxCleanup(config: RunConfig, timeoutMs: number) {
  const child = spawn("pnpm", ["sandbox:down"], {
    cwd: config.root,
    detached: true,
    env: config.childEnv,
    stdio: "inherit",
  })
  const done = new Promise<number>((resolve) => {
    child.once("error", () => resolve(1))
    child.once("exit", (code) => resolve(code ?? 1))
  })

  return await new Promise<number>((resolve) => {
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      void (async () => {
        stopGroup(child)
        await Promise.race([done, delay(5000)])
        stopGroup(child, "SIGKILL")
        resolve(1)
      })()
    }, timeoutMs)
    void done.then((code) => {
      clearTimeout(timer)
      if (!timedOut) resolve(code)
    })
  })
}
