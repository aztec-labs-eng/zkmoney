import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { after, before, beforeEach, test } from "node:test"

const script = fileURLToPath(new URL("./seed-bb-crs.sh", import.meta.url))
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex")

const files = {
  "g1_compressed.dat": Buffer.from("g1".repeat(64)),
  "g2.dat": Buffer.from("g2".repeat(64)),
  "grumpkin_g1_v2.dat": Buffer.from("gk".repeat(128)),
}
const manifest = [
  ["bn254_g1_compressed.dat", "g1_compressed.dat", 64],
  ["bn254_g2.dat", "g2.dat", 128],
  ["grumpkin_g1_v2.flat.dat", "grumpkin_g1_v2.dat", 128],
]
const sandboxEnvDir = fileURLToPath(new URL("../../packages/tooling/sandbox-env/", import.meta.url))
const bbCrsDecisions = (crsDir) =>
  new Promise((resolve) => {
    const child = spawn(
      "node",
      [
        "--input-type=module",
        "-e",
        `import { Crs, GrumpkinCrs } from "@aztec-foundation/bb.js"
         const log = (line) => console.log(line)
         await Crs.new(2, process.env.CRS_DIR, log)
         await GrumpkinCrs.new(2, process.env.CRS_DIR, log)`,
      ],
      { cwd: sandboxEnvDir, env: { ...process.env, CRS_DIR: crsDir } },
    )
    let output = ""
    child.stdout.on("data", (chunk) => (output += chunk))
    child.stderr.on("data", (chunk) => (output += chunk))
    child.on("close", (status) => resolve({ status, output }))
  })
const expected = (entry) => files[entry[1]].subarray(0, entry[2])

let server
let host
let requests
let served = files
before(async () => {
  server = createServer((req, res) => {
    requests.push(req.url)
    const body = served[req.url.slice(1)]
    if (!body) return res.writeHead(404).end()
    const range = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? "")
    const end = range ? Math.min(Number(range[2]), body.length - 1) : body.length - 1
    res.writeHead(range ? 206 : 200, { "Content-Length": end + 1 })
    res.end(body.subarray(0, end + 1))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  host = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())

let dir
let manifestPath
beforeEach(() => {
  requests = []
  served = files
  dir = mkdtempSync(join(tmpdir(), "seed-bb-crs-"))
  manifestPath = join(dir, "manifest")
  writeFileSync(
    manifestPath,
    manifest
      .map((entry) => `${entry[0]} ${entry[1]} ${entry[2]} ${sha256(expected(entry))}`)
      .join("\n") + "\n",
  )
})

const run = () =>
  new Promise((resolve) => {
    const child = spawn("bash", [script], {
      env: {
        ...process.env,
        CRS_PATH: join(dir, "crs"),
        BB_CRS_HOST: host,
        BB_CRS_MANIFEST: manifestPath,
      },
    })
    let stderr = ""
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("close", (status) => resolve({ status, stderr }))
  })
const onDisk = (name) => readFileSync(join(dir, "crs", name))

test("an empty cache is filled with the exact bytes of every entry", async () => {
  const result = await run()
  assert.equal(result.status, 0, result.stderr)
  for (const entry of manifest) assert.deepEqual(onDisk(entry[0]), expected(entry))
  assert.equal(requests.length, 3)
})

test("a valid cache is left alone without a request", async () => {
  await run()
  requests = []
  const result = await run()
  assert.equal(result.status, 0, result.stderr)
  assert.equal(requests.length, 0)
})

test("a file with the right size and wrong bytes is replaced", async () => {
  await run()
  writeFileSync(join(dir, "crs", "bn254_g1_compressed.dat"), Buffer.alloc(64))
  requests = []
  const result = await run()
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(onDisk("bn254_g1_compressed.dat"), expected(manifest[0]))
  assert.deepEqual(requests, ["/g1_compressed.dat"])
})

test("a file with a valid prefix and the wrong length is replaced", async () => {
  await run()
  writeFileSync(
    join(dir, "crs", "bn254_g1_compressed.dat"),
    Buffer.concat([expected(manifest[0]), Buffer.from("tail")]),
  )
  writeFileSync(join(dir, "crs", "bn254_g2.dat"), expected(manifest[1]).subarray(0, 8))
  requests = []
  const result = await run()
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(onDisk("bn254_g1_compressed.dat"), expected(manifest[0]))
  assert.deepEqual(onDisk("bn254_g2.dat"), expected(manifest[1]))
  assert.deepEqual(requests.sort(), ["/g1_compressed.dat", "/g2.dat"])
})

test("a download whose bytes do not match the pin fails and leaves no file behind", async () => {
  served = { ...files, "g1_compressed.dat": Buffer.alloc(64, 7) }
  const result = await run()
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /bn254_g1_compressed\.dat/)
  assert.ok(!readdirSync(join(dir, "crs")).includes("bn254_g1_compressed.dat"))
  assert.ok(readdirSync(join(dir, "crs")).every((name) => !name.includes(".tmp")))
})

test("bb.js takes the cache path for every seeded file and downloads nothing", async () => {
  await run()
  const result = await bbCrsDecisions(join(dir, "crs"))
  assert.equal(result.status, 0, result.output)
  assert.match(result.output, /Using cached compressed CRS of size 2/)
  assert.match(result.output, /Using cached Grumpkin CRS of size 2/)
  assert.doesNotMatch(result.output, /Downloading/)
})
