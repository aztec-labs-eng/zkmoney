import { test } from "node:test"
import assert from "node:assert/strict"
import { canonical, lockKey, requestId } from "./canonical-release.mjs"
import {
  acceptedRequest,
  assertMergeProvenance,
  assertSameRelease,
  pushRequest,
} from "./canonical-push.mjs"
import { canonicalTarget } from "./canonical-target.mjs"

const target = canonicalTarget("canonical-staging")
const revision = "b".repeat(40)

function fixture() {
  const accepted = {
    target: "canonical-staging",
    accountId: target.accountId,
    region: "eu-west-2",
    revision: "a".repeat(40),
    artifacts: { "0xclass": { url: "https://example.test/a.json", sha256: "c".repeat(64) } },
    l1RpcOverrideSha256: "d".repeat(64),
    authority: { chainId: target.chainId, registry: "0xregistry" },
    accountService: { url: target.accountUrl, testMode: true },
    viewerAuthorization: { name: "reviewed", version: 3 },
    nodeAuthorization: { name: "node", version: 2, url: "https://node.test/" },
    storage: {
      walletBucket: "wallet",
      profileBucket: "profile",
      walletDistribution: "wallet-cdn",
      profileDistribution: "profile-cdn",
    },
    before: { objects: {}, lock: null },
  }
  const id = requestId(accepted)
  const db = new Map([
    [`wallet/${lockKey}`, { bytes: Buffer.from(canonical({ requestId: id, state: "complete" })) }],
    [`wallet/releases/requests/${id}.request.json`, { bytes: Buffer.from(canonical(accepted)) }],
  ])
  return { accepted, id, db, get: async (bucket, key) => db.get(`${bucket}/${key}`) ?? null }
}

test("a merge clones the pins of the last completed release and takes the pushed commit", async () => {
  const f = fixture()
  const request = pushRequest(await acceptedRequest("wallet", f.get), revision, "wallet")
  assert.deepEqual(request.artifacts, f.accepted.artifacts)
  assert.equal(request.l1RpcOverrideSha256, f.accepted.l1RpcOverrideSha256)
  assert.deepEqual(request.authority, f.accepted.authority)
  assert.deepEqual(request.viewerAuthorization, f.accepted.viewerAuthorization)
  assert.equal(request.accountService.testMode, true)
  assert.equal(request.revision, revision)
  assert.equal(request.before, undefined, "the merge observes its own baseline")
})

test("a merge does not inherit an ownership transition", async () => {
  const f = fixture()
  f.accepted.supersedes = "e".repeat(64)
  const id = requestId(f.accepted)
  f.db.set(`wallet/${lockKey}`, {
    bytes: Buffer.from(canonical({ requestId: id, state: "complete" })),
  })
  f.db.set(`wallet/releases/requests/${id}.request.json`, {
    bytes: Buffer.from(canonical(f.accepted)),
  })
  const request = pushRequest(await acceptedRequest("wallet", f.get), revision, "wallet")
  assert.equal(request.supersedes, undefined)
})

test("a merge refuses a baseline that another release completed meanwhile", async () => {
  const f = fixture()
  const accepted = await acceptedRequest("wallet", f.get)
  assertSameRelease({ completion: { requestId: f.id, state: "complete" } }, accepted)
  for (const completion of [null, { requestId: "0".repeat(64), state: "complete" }])
    assert.throws(() => assertSameRelease({ completion }, accepted), /completed while the merge/)
})

test("only a merge to next composes a request", () => {
  assertMergeProvenance("push", "refs/heads/next")
  for (const [event, ref] of [
    ["workflow_dispatch", "refs/heads/next"],
    ["workflow_dispatch", "refs/heads/release/1.2"],
    ["workflow_dispatch", "refs/heads/mitch/desired-staging-rehearsal"],
    ["workflow_dispatch", "refs/tags/v1.2.3-desired"],
    ["push", "refs/heads/release/1.2"],
    ["push", "refs/heads/main"],
    [undefined, undefined],
  ])
    assert.throws(() => assertMergeProvenance(event, ref), /dispatch must supply a reviewed one/)
})

test("a merge refuses a production request", async () => {
  const f = fixture()
  f.accepted.target = "canonical-production"
  assert.throws(() => pushRequest(f.accepted, revision, "wallet"), /canonical-staging only/)
})

test("a merge refuses a request that names another bucket", () => {
  const f = fixture()
  assert.throws(() => pushRequest(f.accepted, revision, "another"), /another wallet bucket/)
})

test("a merge refuses a revision that is not the pushed commit", () => {
  const f = fixture()
  for (const bad of [undefined, "", "not-a-sha", "A".repeat(40)])
    assert.throws(() => pushRequest(f.accepted, bad, "wallet"), /pushed commit/)
})

for (const [name, corrupt] of [
  ["no release owns the wallet", (f) => f.db.delete(`wallet/${lockKey}`)],
  [
    "the last release is unfinished",
    (f) =>
      f.db.set(`wallet/${lockKey}`, {
        bytes: Buffer.from(canonical({ requestId: f.id, state: "pending" })),
      }),
  ],
  [
    "the release saved no request",
    (f) => f.db.delete(`wallet/releases/requests/${f.id}.request.json`),
  ],
  [
    "the saved request does not match the release",
    (f) =>
      f.db.set(`wallet/releases/requests/${f.id}.request.json`, {
        bytes: Buffer.from(canonical({ ...f.accepted, revision: "f".repeat(40) })),
      }),
  ],
])
  test(`a merge fails closed when ${name}`, async () => {
    const f = fixture()
    corrupt(f)
    await assert.rejects(acceptedRequest("wallet", f.get))
  })
