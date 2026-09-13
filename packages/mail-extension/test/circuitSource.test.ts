import { afterEach, describe, expect, it } from "vitest"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { gzipSync } from "node:zlib"
import { CIRCUITS, readCircuit } from "../circuitSource"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "invoice-circuit-source-"))
  roots.push(root)
  const compiled = join(root, CIRCUITS.leaf.dir, CIRCUITS.leaf.compiled)
  const archived = join(root, CIRCUITS.leaf.dir, CIRCUITS.leaf.archived)
  const artifact = {
    noir_version: "synthetic-compiler+revision-a",
    hash: "same-untrusted-hash",
    bytecode: gzipSync(Buffer.from("synthetic ACIR A")).toString("base64"),
    abi: {
      parameters: [
        { name: "first", type: { kind: "field" }, visibility: "private" },
        { name: "second", type: { kind: "field" }, visibility: "public" },
      ],
      return_type: { abi_type: { kind: "field" }, visibility: "public" },
      error_types: {},
    },
    debug_symbols: "synthetic debug symbols",
    file_map: { "0": { path: "/synthetic/original.nr", source: "synthetic source" } },
  }
  const write = (which: "compiled" | "archived", value: unknown) => {
    const path = which === "compiled" ? compiled : archived
    const json = Buffer.from(JSON.stringify(value))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, which === "compiled" ? json : gzipSync(json))
    return json
  }
  return { root, compiled, archived, artifact, write }
}

describe("circuit source executable identity", () => {
  it("returns null only when neither copy is present", () => {
    expect(readCircuit(fixture().root, "leaf")).toBeNull()
  })

  it("serves the committed archive without a compiled target", () => {
    const f = fixture(),
      json = f.write("archived", f.artifact)
    expect(readCircuit(f.root, "leaf")).toEqual({ json, from: "archived", path: f.archived })
  })

  it("permits a compiled-only local directory without claiming archive parity", () => {
    const f = fixture(),
      json = f.write("compiled", f.artifact)
    expect(readCircuit(f.root, "leaf")).toEqual({ json, from: "compiled", path: f.compiled })
  })

  it("uses compiled metadata when bytecode, ABI and compiler identity agree", () => {
    const f = fixture()
    f.write("archived", f.artifact)
    const compiled = {
      ...f.artifact,
      hash: "different-untrusted-hash",
      debug_symbols: "different debug symbols",
      file_map: { "9": { path: "/another-checkout/source.nr", source: "changed comment" } },
      // Object-key order does not change the ABI; ordered parameter arrays do.
      abi: {
        error_types: {},
        return_type: { visibility: "public", abi_type: { kind: "field" } },
        parameters: f.artifact.abi.parameters,
      },
    }
    const json = f.write("compiled", compiled)
    expect(readCircuit(f.root, "leaf")).toEqual({ json, from: "compiled", path: f.compiled })
  })

  it("rejects different bytecode despite an identical claimed hash", () => {
    const f = fixture()
    f.write("archived", f.artifact)
    f.write("compiled", {
      ...f.artifact,
      bytecode: gzipSync(Buffer.from("synthetic ACIR B")).toString("base64"),
    })
    expect(() => readCircuit(f.root, "leaf")).toThrow(/Refusing divergent leaf circuit: bytecode/)
  })

  it("rejects reordered ABI parameters despite identical bytecode and claimed hash", () => {
    const f = fixture()
    f.write("archived", f.artifact)
    f.write("compiled", {
      ...f.artifact,
      abi: { ...f.artifact.abi, parameters: [...f.artifact.abi.parameters].reverse() },
    })
    expect(() => readCircuit(f.root, "leaf")).toThrow(/Refusing divergent leaf circuit: ABI/)
  })

  it("rejects a changed compiler revision despite identical bytecode and claimed hash", () => {
    const f = fixture()
    f.write("archived", f.artifact)
    f.write("compiled", { ...f.artifact, noir_version: "synthetic-compiler+revision-b" })
    expect(() => readCircuit(f.root, "leaf")).toThrow(/compiler identity \(noir_version\)/)
  })

  it.each(["bytecode", "abi", "noir_version"])(
    "does not accept a claimed hash when %s is missing",
    (key) => {
      const f = fixture()
      const missing: Record<string, unknown> = { ...f.artifact }
      delete missing[key]
      f.write("archived", missing)
      f.write("compiled", missing)
      expect(() => readCircuit(f.root, "leaf")).toThrow(
        /missing bytecode, ABI or compiler identity/,
      )
    },
  )

  it.each(["compiled", "archived"] as const)(
    "rejects invalid %s JSON rather than taking the other copy",
    (which) => {
      const f = fixture()
      f.write("compiled", f.artifact)
      f.write("archived", f.artifact)
      const invalid = Buffer.from("{interrupted artifact write")
      writeFileSync(
        which === "compiled" ? f.compiled : f.archived,
        which === "compiled" ? invalid : gzipSync(invalid),
      )
      expect(() => readCircuit(f.root, "leaf")).toThrow(/invalid JSON/)
    },
  )

  it("does not ignore an unreadable archive just because a target exists", () => {
    const f = fixture()
    f.write("compiled", f.artifact)
    f.write("archived", f.artifact)
    writeFileSync(f.archived, "not a gzip archive")
    expect(() => readCircuit(f.root, "leaf")).toThrow()
  })
})
