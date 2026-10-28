#!/usr/bin/env node
// Committed compiled artifacts of the contracts a chain runs. Builds extract them instead of
// compiling, so a toolchain bump never moves a deployed class id. A change to a pinned package's
// source fails until someone re-pins it, which is a decision to deploy a new class.
// See docs/conventions/pinned-contracts.md.
//
// Usage:
//   pinned-contracts.mjs extract         # check sources and bytes, write src/artifacts/target/<pkg>/
//   pinned-contracts.mjs check           # the same checks, no writes
//   pinned-contracts.mjs verify          # check, plus recompute every class id
//   pinned-contracts.mjs dirs            # one pinned package dir per line
//   pinned-contracts.mjs pin [pkg ...]   # compile from source and re-pin (default: every pin)

import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gunzipSync, gzipSync } from "node:zlib"

import {
  closure,
  compilablePackages,
  compileFlags,
  repoRoot,
  sha,
  sourceDigest,
} from "./noir-source.mjs"

const PIN_DIR = path.join(repoRoot, "packages/contracts/pinned")
const PINS = path.join(PIN_DIR, "pins.json")
const TARGET = path.join(repoRoot, "packages/contracts/src/artifacts/target")
const SOURCE_SCHEMA = "pin-v1"

export const readPins = () => JSON.parse(readFileSync(PINS, "utf8"))

// What the compile reads: the closure's sources, the git dependency coordinates and the compile
// flags. The toolchain version is left out on purpose: a new compiler alone never re-pins.
export function sourceKey(dir) {
  const abs = path.join(repoRoot, dir)
  const { pkgs, gits } = closure(abs)
  const parts = [`${SOURCE_SCHEMA}|flags=${compileFlags(path.basename(abs))}`]
  for (const d of pkgs) parts.push(`${path.relative(repoRoot, d)}=${sourceDigest(d)}`)
  for (const g of gits) parts.push(`git:${g}`)
  return sha(parts.join("|"))
}

const repin = (name) =>
  `run \`pnpm --filter @obsidion/contracts pin:contracts ${name}\` to re-pin it (this deploys a new class)`

// Every pinned artifact as bytes, after checking its source key and its sha256.
function* checkedArtifacts(pins = readPins()) {
  for (const [name, pin] of Object.entries(pins)) {
    if (sourceKey(pin.dir) !== pin.source) {
      throw new Error(
        `${name}: ${pin.dir} differs from the source it was pinned from; ${repin(name)}`,
      )
    }
    for (const [file, { sha256 }] of Object.entries(pin.artifacts)) {
      const json = gunzipSync(readFileSync(path.join(PIN_DIR, name, `${file}.gz`)))
      if (sha(json) !== sha256) throw new Error(`${name}/${file}: bytes differ from pins.json`)
      yield { name, file, json }
    }
  }
}

export function extract() {
  const written = new Set()
  for (const { name, file, json } of checkedArtifacts()) {
    const dir = path.join(TARGET, name)
    if (!written.has(name)) {
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir, { recursive: true })
      written.add(name)
    }
    writeFileSync(path.join(dir, file), json)
  }
  return [...written]
}

export function check() {
  for (const _ of checkedArtifacts());
}

// @aztec-labs/stdlib loads lazily: extract runs before the workspace is installed in CI.
async function classIdOf(json) {
  const require = createRequire(path.join(repoRoot, "packages/contracts/package.json"))
  const { loadContractArtifact } = await import(require.resolve("@aztec-labs/stdlib/abi"))
  const { getContractClassFromArtifact } = await import(
    require.resolve("@aztec-labs/stdlib/contract")
  )
  const artifact = loadContractArtifact(JSON.parse(json.toString("utf8")))
  return (await getContractClassFromArtifact(artifact)).id.toString()
}

export async function verify() {
  const pins = readPins()
  for (const { name, file, json } of checkedArtifacts(pins)) {
    const expected = pins[name].artifacts[file].classId
    const actual = await classIdOf(json)
    if (actual !== expected) {
      throw new Error(`${name}/${file}: derives class ${actual}, pins.json says ${expected}`)
    }
  }
}

// The compiler writes absolute source paths into an artifact's file_map: this checkout's and nargo's
// dependency cache in $HOME. Pins keep them relative, so they carry no local path and re-pinning on
// another machine gives the same bytes. Class ids do not depend on them.
const relativePaths = (buf) =>
  Buffer.from(
    buf
      .toString("utf8")
      .replaceAll(`"${repoRoot}/`, '"')
      .replace(/"[^"]*\/nargo\/github\.com\//g, '"nargo/github.com/'),
  )

// gzip with a fixed header (no mtime, unix OS byte), so re-pinning identical output changes no bytes.
const gzip = (buf) => {
  const out = gzipSync(buf, { level: 9 })
  out[9] = 3
  return out
}

async function pin(names) {
  const pins = existsSync(PINS) ? readPins() : {}
  const dirs = new Map(
    compilablePackages().map((p) => [path.basename(p), path.relative(repoRoot, p)]),
  )
  const selected = names.length ? names : Object.keys(pins)
  for (const name of selected) {
    if (!dirs.has(name)) throw new Error(`${name}: no compilable Noir package has that name`)
    rmSync(path.join(TARGET, name), { recursive: true, force: true })
  }
  execFileSync("bash", ["packages/contracts/scripts/build_contracts.sh"], {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env, PIN_REBUILD: selected.join(" ") },
  })
  const version = readFileSync(path.join(repoRoot, "package.json"), "utf8").match(
    /--newVersion v?([0-9a-zA-Z.-]+)/,
  )[1]
  for (const name of selected) {
    const files = readdirSync(path.join(TARGET, name))
      .filter((f) => f.endsWith(".json"))
      .sort()
    if (!files.length) throw new Error(`${name}: the compile produced no artifact`)
    rmSync(path.join(PIN_DIR, name), { recursive: true, force: true })
    mkdirSync(path.join(PIN_DIR, name), { recursive: true })
    const artifacts = {}
    for (const file of files) {
      const json = relativePaths(readFileSync(path.join(TARGET, name, file)))
      writeFileSync(path.join(PIN_DIR, name, `${file}.gz`), gzip(json))
      artifacts[file] = { sha256: sha(json), classId: await classIdOf(json) }
      console.log(`pinned ${name}/${file} class ${artifacts[file].classId}`)
    }
    const dir = dirs.get(name)
    pins[name] = { dir, source: sourceKey(dir), aztecVersion: version, artifacts }
  }
  const sorted = Object.fromEntries(Object.entries(pins).sort(([a], [b]) => a.localeCompare(b)))
  writeFileSync(PINS, `${JSON.stringify(sorted, null, 2)}\n`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [cmd, ...rest] = process.argv.slice(2)
  try {
    if (cmd === "extract") console.log(`extracted pinned ${extract().join(", ")}`)
    else if (cmd === "check") check()
    else if (cmd === "verify") await verify()
    else if (cmd === "dirs") for (const p of Object.values(readPins())) console.log(p.dir)
    else if (cmd === "pin") await pin(rest)
    else throw new Error("usage: pinned-contracts.mjs extract|check|verify|dirs|pin [pkg ...]")
  } catch (err) {
    console.error(`pinned-contracts ${cmd ?? ""}: ${err.message}`)
    process.exit(1)
  }
}
