// A label missing from ci3.yml's list starts no run when added, so it takes effect only on the next
// run. These tests hold each copy of that list to the labels CI3 reads.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const repoRoot = fileURLToPath(new URL("../../", import.meta.url))
const workflow = readFileSync(`${repoRoot}.github/workflows/ci3.yml`, "utf8")
const script = readFileSync(`${repoRoot}.github/ci3_labels_to_env.sh`, "utf8")

const labelsRead = [
  ...[...script.matchAll(/has_label "([\w-]+)"/g)].map((match) => match[1]),
  ...[...workflow.matchAll(/labels\.\*\.name, '([\w-]+)'\)/g)].map((match) => match[1]),
]
const triggerLists = [...workflow.matchAll(/fromJSON\('(\[.*?\])'\)/g)].map((match) =>
  JSON.parse(match[1]),
)

test("the labels CI3 reads include its mode and draft labels", () => {
  for (const label of ["ci-full", "ci-draft"]) assert.ok(labelsRead.includes(label), label)
})

test("the concurrency group, job name and job if each list exactly the labels CI3 reads", () => {
  assert.equal(triggerLists.length, 3)
  for (const list of triggerLists)
    assert.deepEqual([...list].sort(), [...new Set(labelsRead)].sort())
})
