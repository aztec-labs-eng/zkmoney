import assert from "node:assert/strict"
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  linkSync,
  statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { gzipSync, gunzipSync } from "node:zlib"
import { createStore, packOutputs, restoreOutputs } from "../src/store.ts"

const output = "packages/example/dist"
const temporary = (t: TestContext) => {
  const root = mkdtempSync(join(tmpdir(), "ci-cache-test-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
function fixture(t: TestContext) {
  const root = temporary(t)
  mkdirSync(join(root, output, "empty"), { recursive: true })
  writeFileSync(join(root, output, "run.js"), "built output", { mode: 0o755 })
  writeFileSync(join(root, "package.json"), "metadata")
  return root
}
interface TestManifest {
  version: number
  roots: unknown
  entries: Record<string, unknown>[]
}
const modify = (buffer: Buffer, mutate: (value: TestManifest) => void) => {
  const value = JSON.parse(gunzipSync(buffer).toString("utf8")) as TestManifest
  mutate(value)
  return gzipSync(JSON.stringify(value))
}

test("filesystem receipts replace atomically under concurrent writers and readers", async (t) => {
  const root = temporary(t)
  const store = createStore(root, { writable: true })
  const values = Array.from({ length: 16 }, (_, i) => Buffer.alloc(100_000, i))
  assert.equal(await store.read("receipts/key"), null)
  const writers = values.map((value) => store.write("receipts/key", value))
  for (let i = 0; i < 16; i++) {
    const found = await store.read("receipts/key")
    if (found)
      assert.ok(
        values.some((value) => value.equals(found)),
        "no partial object is observable",
      )
  }
  assert.ok((await Promise.all(writers)).every(Boolean))
  assert.ok(values.some((value) => value.equals(readFileSync(join(root, "receipts/key")))))
  assert.deepEqual(readdirSync(join(root, "receipts")), ["key"])
})

test("read-only stores cannot publish, and outages and unsafe keys are misses", async (t) => {
  const root = temporary(t)
  assert.equal(await createStore(root).write("receipt", Buffer.from("untrusted")), false)
  assert.deepEqual(readdirSync(root), [])
  for (const key of ["../outside", "/absolute", "a/../b", "a\\b", "a//b", ""]) {
    assert.equal(await createStore(root, { writable: true }).write(key, Buffer.from("bad")), false)
    assert.equal(await createStore(root).read(key), undefined)
  }
  writeFileSync(join(root, "blocked"), "file")
  assert.equal(await createStore(root, { writable: true }).write("blocked/object", Buffer.from("bad")), false)
  assert.equal(await createStore(root).read("blocked/object"), undefined)
  const external = temporary(t)
  symlinkSync(external, join(root, "link"))
  assert.equal(await createStore(root, { writable: true }).write("link/object", Buffer.from("bad")), false)
  assert.equal(await createStore(root).read("link/object"), undefined)
  assert.deepEqual(readdirSync(external), [])
})

test("S3 transport uses argument arrays and read-only mode never invokes writes", async (t) => {
  const root = temporary(t)
  const calls: string[][] = []
  const run = async (command: string, args: string[]) => {
    calls.push([command, ...args])
    assert.equal(command, "aws")
    assert.deepEqual(args.slice(0, 2), ["s3", "cp"])
    if (args[2].startsWith("s3://")) writeFileSync(args[3], "trusted receipt")
    else writeFileSync(join(root, "uploaded"), readFileSync(args[2]))
  }
  const reader = createStore("s3://fake-bucket/cache", { run })
  assert.equal((await reader.read("receipts/key"))?.toString(), "trusted receipt")
  assert.equal(await reader.write("receipts/key", Buffer.from("untrusted")), false)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][3], "s3://fake-bucket/cache/receipts/key")
  const writer = createStore("s3://fake-bucket/cache", { run, writable: true })
  assert.equal(await writer.write("receipts/key", Buffer.from("new")), true)
  assert.equal(readFileSync(join(root, "uploaded"), "utf8"), "new")
  let attempts = 0
  const unavailable = createStore("s3://fake-bucket/cache", {
    writable: true,
    run: async () => {
      attempts++
      throw new Error("offline")
    },
  })
  assert.equal(await unavailable.read("key"), undefined)
  assert.equal(await unavailable.write("key", Buffer.from("new")), false)
  assert.equal(await unavailable.read("another-key"), undefined)
  assert.equal(attempts, 1)
})

test("only confirmed absent objects return null; transport failures remain unavailable", async (t) => {
  const root = temporary(t)
  assert.equal(await createStore(root).read("missing"), null)
  assert.equal(await createStore(undefined).read("missing"), undefined)
  for (const [stderr, expected] of [
    ["An error occurred (404) when calling the HeadObject operation", null],
    ["NoSuchKey", null],
    ["Not Found", null],
    ["An error occurred (403) when calling the HeadObject operation: Forbidden", undefined],
    ["offline", undefined],
  ] as const) {
    const store = createStore("s3://fake-bucket/cache", {
      run: async () => {
        throw Object.assign(new Error("aws failed"), { code: 1, stderr })
      },
    })
    assert.equal(await store.read("receipt"), expected)
  }
})

test("artifacts restore regular files, modes and empty directories, replacing stale output", (t) => {
  const root = fixture(t)
  const packed = packOutputs(root, [output])
  writeFileSync(join(root, output, "stale"), "stale")
  writeFileSync(join(root, output, "run.js"), "changed")
  restoreOutputs(root, [output], packed)
  assert.equal(readFileSync(join(root, output, "run.js"), "utf8"), "built output")
  assert.equal(statSync(join(root, output, "run.js")).mode & 0o777, 0o755)
  assert.deepEqual(readdirSync(join(root, output)).sort(), ["empty", "run.js"])
  assert.deepEqual(readdirSync(join(root, output, "empty")), [])
  assert.equal(readFileSync(join(root, "package.json"), "utf8"), "metadata")
})

test("malicious and corrupt manifests leave previous outputs and metadata intact", (t) => {
  const root = fixture(t)
  const packed = packOutputs(root, [output])
  const changes: ((value: TestManifest) => void)[] = [
    (v) => {
      v.entries[1].path = "../escape"
    },
    (v) => {
      v.entries[1].path = "/absolute"
    },
    (v) => {
      v.entries[1].path = `${output}/../../package.json`
    },
    (v) => {
      v.entries[1].path = "package.json"
    },
    (v) => {
      v.entries[1].path = `${output}/.git/config`
    },
    (v) => {
      v.entries.push(v.entries[0])
    },
    (v) => {
      v.entries.push({ ...v.entries[2], path: `${output}/RUN.js` })
    },
    (v) => {
      v.entries[1].type = "symlink"
      v.entries[1].target = "../../.."
    },
    (v) => {
      v.entries[1].type = "hardlink"
      v.entries[1].target = "package.json"
    },
    (v) => {
      v.entries[0].type = "file"
      v.entries[0].data = ""
    },
    (v) => {
      v.entries[2].data = "%%%="
    },
    (v) => {
      v.entries[2].data = "AB=="
    },
    (v) => {
      v.entries[2].mode = 0o4755
    },
    (v) => {
      v.entries[1].mode = 0
    },
    (v) => {
      v.entries[2].path = `${output}/missing/file`
    },
    (v) => {
      v.entries.shift()
    },
    (v) => {
      v.roots = ["packages/example"]
    },
    (v) => {
      v.version++
    },
    (v) => {
      v.entries = Array(30_001).fill(v.entries[0])
    },
  ]
  for (const change of changes) {
    assert.throws(() => restoreOutputs(root, [output], modify(packed, change)))
    assert.equal(readFileSync(join(root, output, "run.js"), "utf8"), "built output")
    assert.equal(readFileSync(join(root, "package.json"), "utf8"), "metadata")
    assert.equal(
      readdirSync(root).some((name) => name.startsWith(".ci-cache-restore-")),
      false,
    )
  }
  for (const bad of [Buffer.from("not gzip"), packed.subarray(0, packed.length - 4)])
    assert.throws(() => restoreOutputs(root, [output], bad))
})

test("codec refuses broad output roots, links in inputs and existing destination links", (t) => {
  const root = fixture(t)
  const packed = packOutputs(root, [output])
  const unsafe = [
    ["."],
    [".git"],
    ["packages/example"],
    ["package.json"],
    [output, output],
    [output, `${output}/empty`],
  ]
  for (const paths of unsafe) {
    assert.throws(() => packOutputs(root, paths))
    assert.throws(() => restoreOutputs(root, paths, packed))
  }
  const external = temporary(t)
  writeFileSync(join(external, "sentinel"), "untouched")
  symlinkSync(external, join(root, output, "link"))
  assert.throws(() => packOutputs(root, [output]), /symlink/)
  assert.throws(() => restoreOutputs(root, [output], packed), /symlink/)
  rmSync(join(root, output, "link"))
  linkSync(join(external, "sentinel"), join(root, output, "hardlink"))
  assert.throws(() => packOutputs(root, [output]), /unsupported/)
  rmSync(join(root, output), { recursive: true })
  symlinkSync(external, join(root, output))
  assert.throws(() => restoreOutputs(root, [output], packed), /symlink/)
  rmSync(join(root, output))
  rmSync(join(root, "packages/example"), { recursive: true })
  symlinkSync(external, join(root, "packages/example"))
  assert.throws(() => restoreOutputs(root, [output], packed), /symlink/)
  assert.equal(readFileSync(join(external, "sentinel"), "utf8"), "untouched")
  assert.deepEqual(readdirSync(external), ["sentinel"])
})

test("artifacts round-trip multi-megabyte output without recursive base64 validation", (t) => {
  const root = fixture(t)
  const bytes = Buffer.alloc(5 * 1024 * 1024, 173)
  writeFileSync(join(root, output, "large.bin"), bytes)
  const packed = packOutputs(root, [output])
  rmSync(join(root, output, "large.bin"))
  restoreOutputs(root, [output], packed)
  assert.deepEqual(readFileSync(join(root, output, "large.bin")), bytes)
})
