#!/usr/bin/env node
// Checks that each contract in this package's moved src/ files compiles to the creation and runtime bytecode it had
// at the Oxide commit it moved from. Builds that commit's l1-contracts and this package with forge, then compares
// bytecode.object and deployedBytecode.object, with library link placeholders normalized on both sides.
//
//   node scripts/compare-bytecode.mjs [--oxide <oxide checkout at the reference commit>] [--work <dir>]
//
// Without --oxide it extracts l1-contracts at the reference commit from the vendor/oxide submodule and installs its
// dependencies as Oxide's l1-contracts build does: yarn, then fetch_solidity_deps.sh. --work keeps the builds there.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const REFERENCE = "c6806ecc236b080a2818f1efa3f85b64f3b92b9a"
const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const SOL = join(PKG, "solidity")
const REPO = resolve(PKG, "../..")
const FORGE = process.env.FORGE ?? "forge"
// zk.money's own sources, which Oxide never had.
const NOT_MOVED = new Set([
  "src/periphery/HoldingsReader.sol",
  "src/periphery/ZkMoneyConstants.sol",
])

const args = process.argv.slice(2)
const option = (name) => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
const oxideCheckout = option("--oxide")
const work = resolve(option("--work") ?? mkdtempSync(join(tmpdir(), "compare-bytecode-")))
mkdirSync(work, { recursive: true })

const run = (cmd, argv, cwd) => execFileSync(cmd, argv, { cwd, stdio: ["ignore", 2, 2] })
const read = (cmd, argv, cwd) => execFileSync(cmd, argv, { cwd, encoding: "utf8" }).trim()

function oxideL1() {
  if (oxideCheckout) {
    const head = read("git", ["-C", oxideCheckout, "rev-parse", "HEAD"])
    if (head !== REFERENCE) throw new Error(`${oxideCheckout} is at ${head}, not ${REFERENCE}`)
    if (read("git", ["-C", oxideCheckout, "status", "--porcelain", "--", "l1-contracts/src"]))
      throw new Error(`${oxideCheckout} has changes under l1-contracts/src`)
    return join(resolve(oxideCheckout), "l1-contracts")
  }
  const repo = join(REPO, "vendor/oxide")
  try {
    read("git", ["-C", repo, "cat-file", "-e", `${REFERENCE}^{commit}`])
  } catch {
    run("git", ["-C", repo, "fetch", "origin", REFERENCE], repo)
  }
  const dir = join(work, "oxide")
  if (!existsSync(join(dir, "l1-contracts"))) {
    mkdirSync(dir, { recursive: true })
    run("sh", [
      "-c",
      'git -C "$1" archive "$2" l1-contracts | tar -x -C "$3"',
      "sh",
      repo,
      REFERENCE,
      dir,
    ])
  }
  return join(dir, "l1-contracts")
}

function prepareOxide(l1) {
  if (!existsSync(join(l1, "node_modules/@aztec-foundation/l1-artifacts/package.json")))
    run("corepack", ["yarn", "install", "--immutable"], l1)
  if (
    !existsSync(join(l1, ".deps/nitro-validator/src/NitroValidator.sol")) ||
    !existsSync(join(l1, ".deps/solidity-lib/contracts/libs/crypto/ECDSA384.sol"))
  )
    run("bash", ["fetch_solidity_deps.sh"], l1)
}

function build(root, name) {
  const out = join(work, `${name}-out`)
  run(FORGE, ["build", "--out", out, "--cache-path", join(work, `${name}-cache`)], root)
  return out
}

function jsonFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return e.name === "build-info" ? [] : jsonFiles(p)
    return e.name.endsWith(".json") ? [p] : []
  })
}

// Each artifact by `<source path>:<contract>`, the source path as the project's own root names it.
function artifacts(out) {
  const found = new Map()
  for (const file of jsonFiles(out)) {
    const artifact = JSON.parse(readFileSync(file, "utf8"))
    const target = artifact.metadata?.settings?.compilationTarget
    if (!target) continue
    for (const [source, contract] of Object.entries(target))
      found.set(`${source}:${contract}`, artifact)
  }
  return found
}

function movedSources() {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = join(dir, e.name)
      if (e.isDirectory()) return e.name === "generated" ? [] : walk(p)
      return e.name.endsWith(".sol") ? [relative(SOL, p)] : []
    })
  return new Set(walk(join(SOL, "src")).filter((source) => !NOT_MOVED.has(source)))
}

// A library's source path differs between the two roots (vendor/oxide, the pnpm store), and so does its link
// placeholder. Both sides get one placeholder per library.
function canonicalSource(source) {
  const vendored = source.indexOf("vendor/oxide/l1-contracts/")
  if (vendored >= 0) return source.slice(vendored + "vendor/oxide/l1-contracts/".length)
  const nodeModules = source.lastIndexOf("node_modules/")
  return nodeModules >= 0 ? source.slice(nodeModules + "node_modules/".length) : source
}

function normalized(bytecode) {
  let hex = bytecode.object.replace(/^0x/, "")
  for (const [source, libraries] of Object.entries(bytecode.linkReferences ?? {})) {
    for (const [library, refs] of Object.entries(libraries)) {
      const tag = createHash("sha256")
        .update(`${canonicalSource(source)}:${library}`)
        .digest("hex")
      for (const { start, length } of refs) {
        hex =
          hex.slice(0, start * 2) +
          tag.slice(0, length * 2).padEnd(length * 2, "0") +
          hex.slice((start + length) * 2)
      }
    }
  }
  return hex
}

const l1 = oxideL1()
prepareOxide(l1)
run(join(SOL, "bootstrap.sh"), ["deps"], SOL)
const oxide = artifacts(build(l1, "oxide"))
const zkMoney = artifacts(build(SOL, "zk-money"))

const moved = movedSources()
const inMoved = (key) => moved.has(key.slice(0, key.lastIndexOf(":")))
const keys = [...new Set([...oxide.keys(), ...zkMoney.keys()])].filter(inMoved).sort()

const counts = { identical: 0, different: 0, missing: 0 }
console.log(`reference: oxide ${REFERENCE}`)
console.log(`forge: ${read(FORGE, ["--version"]).split("\n")[0]}`)
for (const key of keys) {
  const before = oxide.get(key)
  const after = zkMoney.get(key)
  if (!before || !after) {
    counts.missing++
    console.log(`missing    ${key} (not built by ${before ? "zk.money" : "oxide"})`)
    continue
  }
  const creation = normalized(before.bytecode) === normalized(after.bytecode)
  const runtime = normalized(before.deployedBytecode) === normalized(after.deployedBytecode)
  const size = (bytecode) => (bytecode.object.length - 2) / 2
  const sizes = `creation ${size(after.bytecode)} B, runtime ${size(after.deployedBytecode)} B`
  if (creation && runtime) {
    counts.identical++
    console.log(`identical  ${key} (${sizes})`)
  } else {
    counts.different++
    const which = [!creation && "creation", !runtime && "runtime"].filter(Boolean).join(" and ")
    console.log(`DIFFERENT  ${key} (${which} bytecode differs; ${sizes})`)
  }
}
console.log(
  `${keys.length} contracts in ${moved.size} moved source files: ${counts.identical} identical, ` +
    `${counts.different} different, ${counts.missing} missing`,
)
process.exit(counts.different + counts.missing > 0 ? 1 : 0)
