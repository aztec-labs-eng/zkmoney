import test from "node:test"
import assert from "node:assert/strict"
import { projectAssertionCoverage } from "../aggregate.mjs"

test("assertion coverage counts exact inspected files across every required cell", () => {
  const assertion = { id: "capture", description: "Synthetic screenshot claim", captureStates: [{ planId: "home", files: ["required.png"] }], focusedTests: [{ path: "focused.test.ts" }], externalGateIds: ["device"], limits: "Synthetic only" }
  const manifest = {
    cells: [{ id: "dark", planId: "home" }, { id: "light", planId: "home" }],
    reconciliation: { data: { assertions: [assertion, { ...assertion, id: "behavior", captureStates: [] }, { ...assertion, id: "limit", captureStates: [], focusedTests: [] }], phase0Regressions: [{ ...assertion, id: "F1", captureStates: [{ planId: "home", files: ["another.png"] }] }] } },
  }
  const run = (id, status) => ({ cell: { id }, report: { path: `/tmp/${id}/report.json` }, media: [
    { file: `/tmp/${id}/required.png`, kind: "screenshot", visualStatus: status },
    { file: `/tmp/${id}/nearby.png`, kind: "screenshot", visualStatus: "pass" },
  ] })
  let coverage = projectAssertionCoverage(manifest, [run("dark", "pass"), run("light", "pending_or_failed")])
  assert.equal(coverage[0].mediaRequired, 2)
  assert.equal(coverage[0].mediaPassed, 1)
  assert.equal(coverage[0].status, "pending")
  assert.deepEqual(coverage[0].missingMedia, [{ cellId: "light", file: "required.png" }])
  assert.equal(coverage[1].status, "test-only")
  assert.equal(coverage[2].status, "limits-only")
  assert.equal(coverage[3].mediaPassed, 0)
  coverage = projectAssertionCoverage(manifest, [run("dark", "pass"), run("light", "pass")])
  assert.equal(coverage[0].status, "complete")
  assert.deepEqual(coverage[0].externalGateIds, ["device"])
  assert.equal(coverage[0].focusedTests.length, 1)
  assert.equal(coverage[3].status, "pending")
  assert.equal(projectAssertionCoverage(manifest, [])[0].mediaPassed, 0)
  assert.deepEqual(projectAssertionCoverage({}, []), [])
})
