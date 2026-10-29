import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { dirname, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { loadPatterns, matchPattern, PATTERNS_FILE } from "./patterns.mjs"
import { excerpt, playwrightResults, vitestResults } from "./results.mjs"

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "cli.mjs")
export const RUNNERS = ["vitest", "playwright", "plain"]
/** ci3's `retry: true` gate entry matches this line in a failed attempt's log. */
export const RETRY_LINE = "ci-flake: retry eligible, every failure matches a quarantine entry"
const LOG_TAIL_LINES = 60

export function flakeDir(env = process.env) {
  if (!env.CI_FLAKE_DIR) throw new Error("CI_FLAKE_DIR is not set")
  return resolve(env.CI_FLAKE_DIR)
}

export const patternsFile = (env = process.env) =>
  resolve(env.CI_FLAKE_PATTERNS ?? resolve(ROOT, PATTERNS_FILE))

export function checkUnit(unit) {
  // Artifact paths reject characters such as ":", so a unit name stays plain.
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(unit ?? "")) throw new Error(`Invalid unit name: ${unit}`)
  return unit
}

export const unitDir = (dir, unit) => resolve(dir, "units", checkUnit(unit))

export function attemptsOf(dir, unit) {
  const path = unitDir(dir, unit)
  if (!existsSync(path)) return []
  return readdirSync(path)
    .map((name) => /^attempt-(\d+)$/.exec(name))
    .filter(Boolean)
    .map((match) => Number(match[1]))
    .sort((a, b) => a - b)
    .map((attempt) => resolve(path, `attempt-${attempt}`, "result.json"))
    .filter(existsSync)
    .map((file) => JSON.parse(readFileSync(file, "utf8")))
}

const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`

function outputFileArg(args) {
  const arg = args.find((value) => /^--outputFile(\.json)?=/.test(value))
  return arg?.slice(arg.indexOf("=") + 1)
}

/** The command for one attempt, with the reporter that writes the attempt's JSON report. */
export function attemptCommand({ runner, args, cwd, report, previous, root = ROOT }) {
  let command = [...args]
  const env = {}
  let reportPath = report
  if (runner === "vitest") {
    const retryFiles = [...new Set((previous?.failures ?? []).map((failure) => failure.file))]
    // A retry runs only the files that failed, so it drops the shard that chose the files.
    if (previous && retryFiles.length && !retryFiles.includes(null)) {
      command = command.filter((value, index) => {
        if (value.startsWith("--shard=")) return false
        if (value === "--shard" || command[index - 1] === "--shard") return false
        return true
      })
      command.push(...retryFiles.map((file) => relative(cwd, resolve(root, file))))
    }
    const existing = outputFileArg(command)
    if (existing) reportPath = resolve(cwd, existing)
    else {
      if (!command.some((value) => value.startsWith("--reporter")))
        command.push("--reporter=default")
      command.push("--reporter=json", `--outputFile.json=${report}`)
    }
  } else if (runner === "playwright") env.CI_FLAKE_REPORT = report
  return { command, env, reportPath }
}

function parseReport(runner, path, root) {
  if (runner === "plain" || !existsSync(path)) return null
  try {
    const report = JSON.parse(readFileSync(path, "utf8"))
    return runner === "vitest" ? vitestResults(report, root) : playwrightResults(report, root)
  } catch {
    return null
  }
}

/** Classifies one finished attempt: its failures, their quarantine entries, and retry eligibility. */
export function classifyAttempt({ unit, runner, exitCode, parsed, logTail, patterns }) {
  let failures = parsed?.failed ?? []
  if (exitCode !== 0 && failures.length === 0)
    failures = [{ file: null, name: "(unit)", evidence: excerpt(logTail) }]
  failures = failures.map((failure) => {
    const id = testId(unit, failure)
    return { ...failure, id, pattern: matchPattern(patterns, id, failure.evidence) }
  })
  return {
    unit,
    runner,
    exitCode,
    failures,
    passed: (parsed?.passed ?? []).map((test) => testId(unit, test)),
    retryEligible: exitCode !== 0 && failures.every((failure) => failure.pattern),
  }
}

export const testId = (unit, { file, name }) => [unit, file, name].filter(Boolean).join(" > ")

function run(command, env, cwd, log) {
  return new Promise((resolvePromise, reject) => {
    const out = createWriteStream(log)
    const child = spawn(command[0], command.slice(1), {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    })
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        out.write(chunk)
        process.stdout.write(chunk)
      })
    const forward = (signal) => child.kill(signal)
    process.on("SIGTERM", forward)
    process.on("SIGINT", forward)
    child.once("error", reject)
    child.once("close", (code, signal) => {
      process.off("SIGTERM", forward)
      process.off("SIGINT", forward)
      out.end(() => resolvePromise(code ?? (signal ? 128 : 1)))
    })
  })
}

/** One attempt of a unit. ci3's run_test_cmd starts it, and starts it again when ci3 retries. */
export async function attempt({ unit, runner, args, cwd = process.cwd(), env = process.env }) {
  const dir = flakeDir(env)
  const previous = attemptsOf(dir, unit).at(-1)
  const number = (previous?.attempt ?? 0) + 1
  if (previous && !previous.retryEligible) {
    // ci3 matches its gate against the whole log; this repeats the per-test decision.
    console.log(`ci-flake: attempt ${previous.attempt} of ${unit} has an unquarantined failure`)
    return previous.exitCode || 1
  }
  const attemptDir = resolve(unitDir(dir, unit), `attempt-${number}`)
  mkdirSync(attemptDir, { recursive: true })
  const log = resolve(attemptDir, "output.log")
  const planned = attemptCommand({
    runner,
    args,
    cwd,
    report: resolve(attemptDir, "report.json"),
    previous,
  })
  const started = new Date().toISOString()
  const exitCode = await run(planned.command, planned.env, cwd, log)
  const parsed = parseReport(runner, planned.reportPath, ROOT)
  const logTail = readFileSync(log, "utf8").split("\n").slice(-LOG_TAIL_LINES).join("\n")
  const result = {
    attempt: number,
    started,
    finished: new Date().toISOString(),
    command: planned.command,
    log: relative(dir, log),
    ...classifyAttempt({
      unit,
      runner,
      exitCode,
      parsed,
      logTail,
      patterns: loadPatterns(patternsFile(env)),
    }),
  }
  writeFileSync(resolve(attemptDir, "result.json"), JSON.stringify(result, null, 2))
  if (result.retryEligible) console.log(RETRY_LINE)
  return exitCode
}

/** Runs a unit through ci3's parallelize, which retries it once when the gate entry matches. */
export async function runUnit({
  unit,
  runner,
  timeout,
  args,
  cwd = process.cwd(),
  env = process.env,
}) {
  const dir = flakeDir(env)
  checkUnit(unit)
  if (!RUNNERS.includes(runner)) throw new Error(`Unknown runner: ${runner}`)
  if (!Number.isInteger(timeout) || timeout <= 0) throw new Error("--timeout takes whole seconds")
  const parallelize = resolve(ROOT, "ci3/parallelize")
  if (!existsSync(parallelize))
    throw new Error("ci3 is missing; run `git submodule update --init --depth 1 ci3`")
  const inner = [
    `cd ${quote(cwd)} &&`,
    quote(process.execPath),
    quote(CLI),
    "attempt",
    `--unit ${unit}`,
    `--runner ${runner}`,
    "--",
    ...args.map(quote),
  ].join(" ")
  const hash = createHash("sha256").update(inner).digest("hex").slice(0, 16)
  const runUrl =
    env.GITHUB_RUN_ID &&
    `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
  const child = spawn(parallelize, ["1"], {
    cwd: ROOT,
    stdio: ["pipe", "inherit", "inherit"],
    env: {
      ...env,
      CI_FLAKE_DIR: dir,
      // Redis, the ci3 dashboard, the test cache and Slack stay off; the flake report carries the result.
      CI_REDIS_AVAILABLE: "0",
      DASHBOARD_URL: runUrl || "local",
      USE_TEST_CACHE: "0",
      SLACK_NOTIFY_FLAKE: "0",
      SLACK_NOTIFY_FAIL: "0",
      ALLOW_FLAKES: "1",
      DUMP_FAIL: "1",
    },
  })
  child.stdin.end(`${hash}:TIMEOUT=${timeout}s ${inner}\n`)
  const stop = (signal) => {
    stopTree(child.pid, signal)
    process.exitCode = 128 + (signal === "SIGINT" ? 2 : 15)
  }
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
  return new Promise((resolvePromise, reject) => {
    child.once("error", reject)
    child.once("close", (code) => {
      process.off("SIGTERM", stop)
      process.off("SIGINT", stop)
      resolvePromise(code ?? 1)
    })
  })
}

function descendants(pid) {
  const children = new Map()
  for (const line of execFileSync("ps", ["-e", "-o", "pid=,ppid="], { encoding: "utf8" })
    .trim()
    .split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number)
    children.set(parent, [...(children.get(parent) ?? []), child])
  }
  const found = []
  for (let queue = [pid]; queue.length; ) {
    for (const child of children.get(queue.shift()) ?? []) {
      found.push(child)
      queue.push(child)
    }
  }
  return found
}

const KILL_GRACE_MS = 3000

/**
 * Signals every process under a unit, then kills what is left. ci3 starts the test in process
 * groups of its own (run_test_cmd's job control, then GNU timeout), so a group signal misses it.
 */
function stopTree(pid, signal) {
  const signalAll = (pids, name) => {
    for (const target of pids) {
      try {
        process.kill(target, name)
      } catch {}
    }
  }
  // Collected first: a process whose parent exits moves to init and leaves the tree.
  const tree = [pid, ...descendants(pid)]
  signalAll(tree, signal)
  setTimeout(() => signalAll([...tree, ...tree.flatMap(descendants)], "SIGKILL"), KILL_GRACE_MS)
}
