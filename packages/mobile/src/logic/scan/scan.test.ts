import type { EngineContact, EngineReply, ScanReading } from "@obsidion/mobile-engine/protocol"
import assert from "node:assert/strict"
import { test } from "node:test"
import { afterScan, cameraStep, type ScanNext } from "./scan.ts"

const ALEX: EngineContact = { tag: "alex", name: "Alex", address: "0xa1" }
const read = (value: ScanReading): EngineReply<"readScan"> => ({ ok: true, value })

test("a tag to find, or a pay link with no request, opens Send on that tag", () => {
  assert.deepEqual(afterScan(read({ kind: "searchTag", tag: "leo" }), [ALEX]), {
    kind: "send",
    tag: "leo",
  })
  assert.deepEqual(afterScan(read({ kind: "pay", tag: "leo" }), [ALEX]), {
    kind: "send",
    tag: "leo",
  })
})

test("a saved contact opens their page, and one the book holds no @tag for is not in the app yet", () => {
  assert.deepEqual(afterScan(read({ kind: "contact", id: "alex" }), [ALEX]), {
    kind: "contact",
    contact: ALEX,
  })
  assert.deepEqual(afterScan(read({ kind: "contact", id: "0xb2" }), [ALEX]), {
    kind: "missing",
    feature: "untagged",
  })
})

test("a paylink opens its claim sheet on the page's id", () => {
  assert.deepEqual(afterScan(read({ kind: "paylink", id: "l1" }), []), {
    kind: "paylink",
    id: "l1",
  })
})

test("requests and connect codes are not in the app yet", () => {
  const cases: [ScanReading, ScanNext][] = [
    [
      { kind: "request", fragment: "f" },
      { kind: "missing", feature: "request" },
    ],
    [
      { kind: "pay", tag: "leo", fragment: "f" },
      { kind: "missing", feature: "request" },
    ],
    [
      { kind: "connect", packet: "p" },
      { kind: "missing", feature: "connect" },
    ],
  ]
  for (const [reading, next] of cases) assert.deepEqual(afterScan(read(reading), []), next)
})

test("the reader's reason, or a failed request, is a problem the scanner words", () => {
  assert.deepEqual(afterScan(read({ kind: "error", reason: "ownTag" }), []), {
    kind: "problem",
    problem: "ownTag",
  })
  const failed: EngineReply<"readScan"> = { ok: false, failure: { code: "wallet.notReady" } }
  assert.deepEqual(afterScan(failed, []), {
    kind: "problem",
    problem: "failed",
    failure: { code: "wallet.notReady" },
  })
})

test("the camera waits for an answer, scans once granted, then asks again or points to Settings", () => {
  assert.equal(cameraStep(null, false), "asking")
  assert.equal(cameraStep({ status: "undetermined", canAskAgain: true }, false), "asking")
  assert.equal(cameraStep({ status: "granted", canAskAgain: true }, false), "live")
  assert.equal(cameraStep({ status: "denied", canAskAgain: true }, false), "allow")
  assert.equal(cameraStep({ status: "denied", canAskAgain: false }, false), "settings")
  assert.equal(cameraStep({ status: "granted", canAskAgain: true }, true), "none")
})
