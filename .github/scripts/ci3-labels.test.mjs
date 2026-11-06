// A label missing from ci3.yml's list starts no run when added, so it takes effect only on the next
// run. This test holds each copy of that list to the labels CI3 reads.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const repoRoot = fileURLToPath(new URL("../../", import.meta.url))
const workflow = readFileSync(`${repoRoot}.github/workflows/ci3.yml`, "utf8")
const script = readFileSync(`${repoRoot}.github/ci3_labels_to_env.sh`, "utf8")

const captures = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1])

test("the concurrency group, job name and job if each list exactly the labels CI3 reads", () => {
  const labelsRead = new Set([
    ...captures(script, /has_label "([\w-]+)"/g),
    ...captures(workflow, /labels\.\*\.name, '([\w-]+)'\)/g),
  ])
  const triggerLists = captures(workflow, /fromJSON\('(\[.*?\])'\)/g)

  assert.equal(triggerLists.length, 3)
  for (const list of triggerLists) assert.deepEqual(new Set(JSON.parse(list)), labelsRead)
})
