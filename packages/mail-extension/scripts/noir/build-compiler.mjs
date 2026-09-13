import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const revision = "75061fab15986eedee4e7d9104ff87dd9fa4ca10"
const patchHash = "f5ecd573cd59b11becd8f46dba3db9661def23f6bc1acff19b832ac1aada29d1"
const rustVersion = "1.98.1"
const patch = fileURLToPath(new URL("./constraint-ancestry-cache.patch", import.meta.url))
const cache = join(
  process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
  "obsidion-noir",
  `${revision}-${patchHash}`,
)
const source = join(cache, "source")
const target = join(source, "target")
const receipt = join(cache, "compiler.json")
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex")

function binaryFor(host) {
  if (typeof host !== "string" || !/^[a-zA-Z0-9_-]+$/.test(host))
    throw new Error("Invalid compiler host")
  return join(target, host, "release", process.platform === "win32" ? "nargo.exe" : "nargo")
}

function run(command, args, { cwd = source, capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    // Keep stdout exclusively for the compiler path consumed by build-fast-circuits.sh.
    stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", 2, 2],
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status})\n${result.stderr || ""}`,
    )
  }
  return result.stdout || ""
}

function checkSource() {
  if (run("git", ["rev-parse", "HEAD"], { capture: true }).trim() !== revision) {
    throw new Error(`Unexpected Noir revision in ${source}`)
  }
  const diff = run(
    "git",
    ["diff", "HEAD", "--binary", "--full-index", "--no-ext-diff", "--no-color"],
    {
      capture: true,
    },
  )
  if (digest(diff) !== patchHash)
    throw new Error(`Noir source differs from the pinned patch: ${source}`)
  const untracked = run("git", ["ls-files", "--others", "--exclude-standard"], { capture: true })
  if (untracked.trim()) throw new Error(`Unexpected files in Noir source: ${untracked.trim()}`)
}

function toolchain() {
  for (const name of [rustVersion, "stable"]) {
    const result = spawnSync("rustup", ["run", name, "rustc", "--version"], { encoding: "utf8" })
    if (result.status === 0 && result.stdout.startsWith(`rustc ${rustVersion} (`)) return name
  }
  run("rustup", ["toolchain", "install", rustVersion, "--profile", "minimal"], { cwd: cache })
  return rustVersion
}

try {
  if (digest(readFileSync(patch)) !== patchHash)
    throw new Error("Noir patch digest does not match its pin")
  mkdirSync(cache, { recursive: true })
  if (!existsSync(source)) {
    const staging = mkdtempSync(join(cache, "source-"))
    try {
      const options = { cwd: staging }
      run("git", ["init", "--quiet"], options)
      run(
        "git",
        ["fetch", "--depth", "1", "https://github.com/noir-lang/noir.git", revision],
        options,
      )
      run("git", ["checkout", "--detach", "FETCH_HEAD"], options)
      run("git", ["apply", "--check", patch], options)
      run("git", ["apply", patch], options)
      renameSync(staging, source)
    } catch (error) {
      rmSync(staging, { recursive: true, force: true })
      throw error
    }
  }
  checkSource()
  let binary
  if (existsSync(receipt)) {
    const held = JSON.parse(readFileSync(receipt, "utf8"))
    binary = binaryFor(held.host)
    if (
      held.revision !== revision ||
      held.patchHash !== patchHash ||
      held.rustVersion !== rustVersion ||
      held.binaryHash !== digest(readFileSync(binary)) ||
      held.compilerVersion !== run(binary, ["--version"], { capture: true })
    ) {
      throw new Error(`Cached compiler identity does not match ${receipt}`)
    }
  } else {
    const rust = toolchain()
    const details = run("rustup", ["run", rust, "rustc", "-vV"], { capture: true })
    const host = details.match(/^host: (.+)$/m)?.[1]
    binary = binaryFor(host)
    // Bind the receipt to this build's output despite inherited Cargo target settings.
    const output = ["--target-dir", target, "--target", host]
    for (const testFilter of ["check_for_missing_brillig_constraints", "loop_invariant"]) {
      run("cargo", [
        `+${rust}`,
        "test",
        "--locked",
        "--release",
        "-p",
        "noirc_evaluator",
        "--features",
        "bn254",
        testFilter,
        "-j",
        "24",
        ...output,
      ])
    }
    run("cargo", [
      `+${rust}`,
      "build",
      "--locked",
      "--release",
      "-p",
      "nargo_cli",
      "-j",
      "24",
      ...output,
    ])
    checkSource()
    const identity = {
      revision,
      patchHash,
      rustVersion,
      host,
      compilerVersion: run(binary, ["--version"], { capture: true }),
      binaryHash: digest(readFileSync(binary)),
    }
    writeFileSync(`${receipt}.tmp`, `${JSON.stringify(identity, null, 2)}\n`)
    renameSync(`${receipt}.tmp`, receipt)
  }
  process.stdout.write(`${binary}\n`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
