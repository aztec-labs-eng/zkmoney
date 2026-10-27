#!/usr/bin/env node
// Builds the measured suite map (docs/ci-test-tiers.md#coverage-map): the repository source files
// each web E2E suite executed, resolved through the build's hidden source maps.
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

export const MAP_VERSION = 1

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))

function lineStarts(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1)
  return starts
}

/** Resolves a source path to a repository file, or null for third-party and virtual modules. */
function repoFile(root, path) {
  if (!path || path.includes("\0") || !existsSync(path)) return null
  const real = realpathSync(path)
  const rel = relative(root, real)
  if (rel.startsWith("..") || rel.split(sep).includes("node_modules")) return null
  return rel.split(sep).join("/")
}

/**
 * The segments of one bundle file, each resolved to a repository source. A workspace package
 * reaches the bundle as its compiled `dist`, so a source with its own map is followed once more.
 */
export async function bundleSegments(root, file) {
  // Imported here so `merge` runs with bare node, without an install.
  const { TraceMap, eachMapping, originalPositionFor } = await import("@jridgewell/trace-mapping")
  const mapPath = `${file}.map`
  if (!existsSync(mapPath)) return null
  const starts = lineStarts(readFileSync(file, "utf8"))
  const bundle = new TraceMap(readJson(mapPath), mapPath)
  const nested = new Map()
  const nestedMap = (path) => {
    if (!nested.has(path)) {
      const map = existsSync(`${path}.map`)
        ? new TraceMap(readJson(`${path}.map`), `${path}.map`)
        : null
      nested.set(path, map)
    }
    return nested.get(path)
  }
  const files = []
  const index = new Map()
  const offsets = []
  const owners = []
  eachMapping(bundle, (m) => {
    if (!m.source) return
    const source = resolve(m.source)
    let path = source
    const inner = nestedMap(source)
    if (inner) {
      const original = originalPositionFor(inner, {
        line: m.originalLine,
        column: m.originalColumn,
      })
      if (original.source) path = resolve(original.source)
    }
    const rel = repoFile(root, path)
    if (!rel) return
    if (!index.has(rel)) {
      index.set(rel, files.length)
      files.push(rel)
    }
    offsets.push(starts[m.generatedLine - 1] + m.generatedColumn)
    owners.push(index.get(rel))
  })
  const order = offsets.map((_, i) => i).sort((a, b) => offsets[a] - offsets[b])
  return { files, offsets: order.map((i) => offsets[i]), owners: order.map((i) => owners[i]) }
}

/** The source files whose segments start inside an executed interval. */
export function executedFiles(segments, intervals) {
  const hit = new Set()
  let j = 0
  for (let i = 0; i < segments.offsets.length; i++) {
    const offset = segments.offsets[i]
    while (j < intervals.length && intervals[j][1] <= offset) j++
    if (j < intervals.length && intervals[j][0] <= offset)
      hit.add(segments.files[segments.owners[i]])
  }
  return hit
}

/** Each suite's result and executed files from one shared E2E run directory. */
export async function capture({ root, results, dist }) {
  const cache = new Map()
  const segmentsFor = async (url) => {
    let path
    try {
      path = join(dist, decodeURIComponent(new URL(url).pathname))
    } catch {
      return null
    }
    if (!path.startsWith(dist) || !existsSync(path)) return null
    if (!cache.has(path)) cache.set(path, await bundleSegments(root, path))
    return cache.get(path)
  }
  const suites = {}
  for (const id of readdirSync(results)) {
    const resultPath = join(results, id, "result.json")
    if (!existsSync(resultPath)) continue
    const { status } = readJson(resultPath)
    const coveragePath = join(results, id, "coverage.json")
    if (!existsSync(coveragePath)) {
      suites[id] = { status, captured: false }
      continue
    }
    const files = new Set()
    let unmapped = 0
    for (const [url, intervals] of Object.entries(readJson(coveragePath).scripts)) {
      const segments = await segmentsFor(url)
      if (!segments) {
        unmapped++
        continue
      }
      for (const file of executedFiles(segments, intervals)) files.add(file)
    }
    suites[id] = { status, captured: files.size > 0, unmapped, files: [...files].sort() }
  }
  return { suites }
}

/**
 * Folds run captures into the previous map. A passed suite's capture replaces its entry. A failed
 * or uncaptured suite stops early, so its files only add to the entry and its commit stays put.
 */
export function merge({ previous, captures, commit, branch, now }) {
  const usable = previous?.version === MAP_VERSION && previous.branch === branch
  const suites = { ...(usable ? previous.suites : {}) }
  const lastRun = {}
  // When any suite last captured coverage. `updated` moves even when no capture landed.
  let captured = usable ? previous.captured : undefined
  for (const run of captures) {
    for (const [id, result] of Object.entries(run.suites)) {
      lastRun[id] = result.captured ? result.status : "uncaptured"
      if (!result.captured) continue
      captured = now
      if (result.status === "passed") {
        suites[id] = { commit, captured: now, files: result.files }
      } else if (suites[id]) {
        suites[id] = {
          ...suites[id],
          files: [...new Set([...suites[id].files, ...result.files])].sort(),
        }
      }
    }
  }
  return { version: MAP_VERSION, branch, updated: now, captured, lastRun, suites }
}

function option(args, name) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2)
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
  const out = option(args, "--out")
  if (command === "capture") {
    const result = await capture({
      root,
      results: resolve(option(args, "--results")),
      dist: resolve(option(args, "--dist")),
    })
    writeFileSync(out, JSON.stringify(result))
    for (const [id, suite] of Object.entries(result.suites))
      console.log(
        `${id}: ${suite.status}, ${suite.files?.length ?? 0} files, ${
          suite.unmapped ?? 0
        } unmapped scripts`,
      )
  } else if (command === "merge") {
    const previousPath = option(args, "--previous")
    const flags = new Set(["--previous", "--out", "--commit", "--branch"])
    const captures = args.filter((arg, i) => !flags.has(arg) && !flags.has(args[i - 1]))
    const map = merge({
      previous: previousPath && existsSync(previousPath) ? readJson(previousPath) : null,
      captures: captures.map(readJson),
      commit: option(args, "--commit"),
      branch: option(args, "--branch"),
      now: new Date().toISOString(),
    })
    writeFileSync(out, JSON.stringify(map))
    console.log(`Wrote ${Object.keys(map.suites).length} suites to ${out}`)
  } else {
    console.error("Usage: coverage-map.mjs capture --results <dir> --dist <dir> --out <file>")
    console.error(
      "       coverage-map.mjs merge [--previous <map>] --commit <sha> --branch <name> --out <file> <capture>...",
    )
    process.exit(2)
  }
}
