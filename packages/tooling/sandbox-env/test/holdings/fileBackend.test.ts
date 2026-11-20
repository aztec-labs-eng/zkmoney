import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, expect, it } from "vitest"
import { backendContract } from "../../../../front-core/test/engine/backendContract"
import { fileBackend } from "../../scripts/holdings/fileBackend"
import { atomicWrite } from "../../scripts/lib/atomicWrite"

const dir = mkdtempSync(join(tmpdir(), "holdings-db-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let opened = 0
let path = ""
let full = false
const save: typeof atomicWrite = (...write) => {
  if (full) throw new Error("the disk is full")
  atomicWrite(...write)
}
backendContract(
  "holdings file backend",
  () => fileBackend((path = join(dir, `${opened++}.json`)), save),
  { reopen: () => fileBackend(path), failing: (on) => void (full = on) },
)

it("refuses a file that is not a saved database, and leaves it as it was", () => {
  const broken = join(dir, "broken.json")
  writeFileSync(broken, "{")
  expect(() => fileBackend(broken)).toThrow(expect.objectContaining({ code: "config.invalid" }))
  expect(readFileSync(broken, "utf8")).toBe("{")
})

it("saves into a directory that does not exist yet", async () => {
  const nested = join(dir, "accounts", "db", "a.json")
  await fileBackend(nested).apply([["k", "v"]])
  expect(await fileBackend(nested).get("k")).toBe("v")
})
