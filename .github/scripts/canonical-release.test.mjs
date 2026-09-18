import { canonicalTarget, assertCanonicalDispatch } from "./canonical-target.mjs"
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  canonical,
  releaseObjects,
  hash,
  lockKey,
  mutableFiles,
  runtimeFiles,
  publishCanonical,
  loadCanonicalRelease,
  requestId,
} from "./canonical-release.mjs"

function fixture(production = false) {
  const target = canonicalTarget(production ? "canonical-production" : "canonical-staging")
  const db = new Map()
  let sequence = 0
  let stopAt,
    writes = 0
  const key = (bucket, key) => `${bucket}/${key}`
  const save = (bucket, name, bytes) => {
    const object = {
      bytes: Buffer.from(bytes),
      sha256: hash(bytes),
      etag: String(++sequence),
      versionId: String(sequence),
    }
    db.set(key(bucket, name), object)
    return object
  }
  const pin = ({ sha256, etag, versionId }) => ({ sha256, etag, versionId })
  const profile = {
    profileId: target.profileId,
    network: target.network,
    shared: { l1ChainId: Number(target.chainId) },
    current: "old",
    versions: {
      old: {
        oxide: { portal: "0x" + "1".repeat(40), manifestUrl: "https://example.test/manifest.json" },
        accountServiceUrl: target.accountUrl,
      },
    },
  }
  const profileBytes = Buffer.from(JSON.stringify(profile))
  const before = { objects: {}, lock: null }
  const files = new Map()
  for (const name of [...mutableFiles, ...runtimeFiles]) {
    const bytes = Buffer.from(
      name === "passkey-target.json"
        ? JSON.stringify({ environment: target.passkeyEnvironment, rpId: target.passkeyRpId })
        : `old ${name}`,
    )
    before.objects[name] = pin(save("wallet", name, bytes))
    files.set(name, bytes)
  }
  before.objects.profile = pin(save("profile", `profiles/${target.profileId}.json`, profileBytes))
  files.set("assets/new.js", Buffer.from("new code"))
  files.set("index.html", Buffer.from("new index"))
  const request = {
    target: production ? "canonical-production" : "canonical-staging",
    accountId: target.accountId,
    region: "eu-west-2",
    frontendUrl: target.frontendUrl,
    profileUrl: target.profileUrl,
    profileId: target.profileId,
    versionId: "old",
    revision: "a".repeat(40),
    profileSha256: hash(profileBytes),
    portal: profile.versions.old.oxide.portal,
    manifestUrl: profile.versions.old.oxide.manifestUrl,
    passkeyEnvironment: target.passkeyEnvironment,
    passkeyRpId: target.passkeyRpId,
    authority: { chainId: target.chainId },
    admissionGate: true,
    proxy: { mode: "retain" },
    accountService: {
      url: target.accountUrl,
      identitySha256: "b".repeat(64),
      testMode: false,
    },
    storage: {
      walletBucket: "wallet",
      profileBucket: "profile",
      walletDistribution: "wallet-cdn",
      profileDistribution: "profile-cdn",
    },
    before,
  }
  const stamp = () =>
    files.set(
      "build-target.json",
      Buffer.from(
        JSON.stringify({
          sourceRevision: request.revision,
          profileSnapshotSha256: request.profileSha256,
          desiredRequest: requestId(request),
        }),
      ),
    )
  stamp()
  const store = {
    get: async (bucket, name) => db.get(key(bucket, name)) ?? null,
    put: async (bucket, name, bytes, expected, idempotent = false) => {
      const current = db.get(key(bucket, name)) ?? null
      if (idempotent && current?.sha256 === hash(bytes)) return
      assert.equal(current?.etag ?? null, expected?.etag ?? null, `conditional write ${name}`)
      save(bucket, name, bytes)
      if (++writes === stopAt) throw new Error("connection lost after write")
    },
    assertEnvironment: async () => {},
    invalidate: async () => {},
    assertDelivery: async (_request, objects) => {
      for (const object of objects)
        assert.equal(db.get(key(object.bucket, object.key)).sha256, hash(object.bytes))
    },
  }
  return {
    db,
    files,
    request,
    profileBytes,
    store,
    save,
    stamp,
    stop: (at) => {
      stopAt = at
    },
    run: () => publishCanonical(request, files, profileBytes, store),
    writes: () => writes,
  }
}

test("canonical release retains history, the proxy and runtime pair, and converges on retry", async () => {
  const f = fixture()
  const id = await f.run()
  assert.deepEqual(JSON.parse(f.db.get(`wallet/${lockKey}`).bytes), {
    requestId: id,
    state: "complete",
  })
  const before = f.writes()
  await f.run()
  assert.equal(f.writes(), before)
  assert.equal(
    f.db.get(`wallet/releases/rollback/${id}/wallet/index.html`).bytes.toString(),
    "old index.html",
  )
})

for (let interruption = 1; interruption <= 24; interruption++) {
  test(`resumes the exact release after write ${interruption}`, async () => {
    const f = fixture()
    f.stop(interruption)
    try {
      await f.run()
    } catch (error) {
      assert.match(error.message, /connection lost/)
    }
    f.stop(undefined)
    await f.run()
    assert.equal(JSON.parse(f.db.get(`wallet/${lockKey}`).bytes).state, "complete")
  })
}

test("concurrent canonical writes and partial-release ownership are never overwritten", async () => {
  const f = fixture()
  f.save("wallet", "index.html", Buffer.from("another release"))
  await assert.rejects(f.run(), /outside the request/)
  assert.equal(f.db.get("wallet/index.html").bytes.toString(), "another release")
  f.request.revision = "c".repeat(40)
  f.stamp()
  await assert.rejects(f.run(), /owns publication/)
})

test("rebuilds with different asset bytes cannot resume a saved release", async () => {
  const f = fixture()
  f.store.assertDelivery = async () => {
    throw new Error("connection lost")
  }
  await assert.rejects(f.run(), /connection lost/)
  f.files.set("assets/new.js", Buffer.from("another build"))
  await assert.rejects(f.run(), /different release bytes/)
})

test("changed SQLite runtime and passkey targets stop before remote writes", async () => {
  const f = fixture()
  f.files.set(runtimeFiles[0], Buffer.from("incompatible wasm"))
  await assert.rejects(f.run(), /SQLite runtime/)
  assert.equal(f.writes(), 0)
})

test("a failed delivery check cannot declare publication complete", async () => {
  const f = fixture()
  f.store.assertDelivery = async () => {
    throw new Error("edge is stale")
  }
  await assert.rejects(f.run(), /edge is stale/)
  assert.equal(JSON.parse(f.db.get(`wallet/${lockKey}`).bytes).state, "pending")
})

test("profile history is preserved during rollback too", async () => {
  const f = fixture()
  const live = JSON.parse(f.profileBytes)
  live.versions.new = { activeFunds: true }
  f.save("profile", "profiles/staging-v5.json", Buffer.from(JSON.stringify(live)))
  await assert.rejects(f.run(), /Historical profile version new/)
  assert.equal(f.writes(), 0)
})

test("another passkey RP is rejected before publication", async () => {
  const f = fixture()
  f.files.set(
    "passkey-target.json",
    Buffer.from(JSON.stringify({ environment: "staging", rpId: "zk.money" })),
  )
  await assert.rejects(f.run(), /passkey target/)
  assert.equal(f.writes(), 0)
})

test("an interrupted release resumes its saved bytes even when a rebuild differs", async () => {
  const f = fixture()
  const deliver = f.store.assertDelivery
  f.store.assertDelivery = async () => {
    throw new Error("edge unavailable")
  }
  await assert.rejects(f.run(), /edge unavailable/)
  f.files.set("assets/new.js", Buffer.from("different rebuild"))
  const saved = await loadCanonicalRelease(f.request, f.store)
  assert.equal(saved.files.get("assets/new.js").toString(), "new code")
  f.store.assertDelivery = deliver
  await publishCanonical(f.request, saved.files, saved.profileBytes, f.store)
  assert.equal(JSON.parse(f.db.get(`wallet/${lockKey}`).bytes).state, "complete")
})
test("a completed release saves the request a later merge clones", async () => {
  const f = fixture()
  const id = await f.run()
  const saved = f.db.get(`wallet/releases/requests/${id}.request.json`)
  assert.ok(saved, "the accepted request is stored beside its journal")
  assert.equal(requestId(JSON.parse(saved.bytes)), id)
  const before = f.writes()
  await f.run()
  assert.equal(f.writes(), before)
})

test("a release interrupted before this change resumes and backfills its saved request", async () => {
  const f = fixture()
  f.store.assertDelivery = async () => {
    throw new Error("edge unavailable")
  }
  await assert.rejects(f.run(), /edge unavailable/)
  const id = requestId(f.request)
  f.db.delete(`wallet/releases/requests/${id}.request.json`)
  assert.ok(f.db.get(`wallet/releases/requests/${id}.json`), "the old journal survives untouched")
  f.store.assertDelivery = async () => {}
  const saved = await loadCanonicalRelease(f.request, f.store)
  await publishCanonical(f.request, saved.files, saved.profileBytes, f.store)
  assert.equal(JSON.parse(f.db.get(`wallet/${lockKey}`).bytes).state, "complete")
  assert.equal(
    requestId(JSON.parse(f.db.get(`wallet/releases/requests/${id}.request.json`).bytes)),
    id,
  )
})

test("objects that share bytes are stored as one blob", async () => {
  const f = fixture()
  f.files.set("assets/copy.js", f.files.get("assets/new.js"))
  await f.run()
  assert.equal(
    [...f.db.keys()].filter((name) => name.startsWith("wallet/releases/blobs/")).length,
    new Set([...f.files.values(), f.profileBytes].map(hash)).size,
  )
})

test("missing saved bytes cannot resume a canonical release", async () => {
  const f = fixture()
  await f.run()
  f.db.delete(`wallet/releases/blobs/${hash(f.files.get("index.html"))}`)
  await assert.rejects(loadCanonicalRelease(f.request, f.store), /missing or corrupt/)
})

test("only an explicit residual plan with the exact observed lock can supersede a stuck release", async () => {
  const f = fixture()
  const deliver = f.store.assertDelivery
  f.store.assertDelivery = async () => {
    throw new Error("interrupted")
  }
  await assert.rejects(f.run(), /interrupted/)
  const oldRequest = structuredClone(f.request)
  const oldId = requestId(oldRequest)
  const lock = f.db.get(`wallet/${lockKey}`)
  const pin = ({ sha256, etag, versionId }) => ({ sha256, etag, versionId })
  f.request.before.lock = pin(lock)
  f.request.before.completion = JSON.parse(lock.bytes)
  for (const name of Object.keys(f.request.before.objects)) {
    const key = name === "profile" ? "profile/profiles/staging-v5.json" : `wallet/${name}`
    f.request.before.objects[name] = pin(f.db.get(key))
  }
  f.request.revision = "c".repeat(40)
  f.stamp()
  await assert.rejects(f.run(), /owns publication/)
  f.request.supersedes = oldId
  f.stamp()
  f.store.assertDelivery = deliver
  await f.run()
  assert.equal(JSON.parse(f.db.get(`wallet/${lockKey}`).bytes).requestId, requestId(f.request))
  const saved = await loadCanonicalRelease(oldRequest, f.store)
  await assert.rejects(
    publishCanonical(oldRequest, saved.files, saved.profileBytes, f.store),
    /owns publication/,
  )
})

test("generated density asset names are valid but URL and traversal syntax are rejected", () => {
  const f = fixture()
  f.files.set("assets/wallet-logo@3x-abc.svg", Buffer.from("svg"))
  assert.doesNotThrow(() => releaseObjects(f.request, f.files, f.profileBytes))
  for (const key of ["assets/../index.html", "assets/a?x=1", "assets/a#x", "assets/%2e%2e/a"]) {
    f.files.set(key, Buffer.from("invalid"))
    assert.throws(() => releaseObjects(f.request, f.files, f.profileBytes), /Unreviewed/)
    f.files.delete(key)
  }
})

test("canonical release rejects a bundle that lost the pinned browser RPC", () => {
  const f = fixture()
  f.request.l1RpcOverrideSha256 = "c".repeat(64)
  const build = JSON.parse(f.files.get("build-target.json"))
  build.desiredRequest = requestId(f.request)
  f.files.set("build-target.json", Buffer.from(JSON.stringify(build)))
  assert.throws(() => releaseObjects(f.request, f.files, f.profileBytes), /L1 RPC override differs/)
  build.l1RpcOverrideSha256 = f.request.l1RpcOverrideSha256
  f.files.set("build-target.json", Buffer.from(JSON.stringify(build)))
  assert.doesNotThrow(() => releaseObjects(f.request, f.files, f.profileBytes))
})

for (const field of [
  "accountId",
  "frontendUrl",
  "profileUrl",
  "profileId",
  "passkeyEnvironment",
  "passkeyRpId",
]) {
  test(`production rejects staging ${field} before any write`, async () => {
    const f = fixture(true)
    f.request[field] = fixture().request[field]
    f.stamp()
    await assert.rejects(f.run(), /Invalid canonical/)
    assert.equal(f.writes(), 0)
  })
}
for (const mutation of [
  (r) => (r.accountService.testMode = true),
  (r) => (r.authority.chainId = "11155111"),
  (r) => (r.accountService.url = "https://account.staging.zk.money"),
]) {
  test("production rejects test mode, Sepolia and staging account API", async () => {
    const f = fixture(true)
    mutation(f.request)
    f.stamp()
    await assert.rejects(f.run(), /Invalid canonical/)
    assert.equal(f.writes(), 0)
  })
}
for (let interruption = 1; interruption <= 24; interruption++) {
  test(`production resumes saved mainnet release after write ${interruption}`, async () => {
    const f = fixture(true)
    f.stop(interruption)
    try {
      await f.run()
    } catch (e) {
      assert.match(e.message, /connection lost/)
    }
    f.stop(undefined)
    await f.run()
    assert.equal(JSON.parse(f.db.get(`wallet/${lockKey}`).bytes).state, "complete")
    const before = f.writes()
    await f.run()
    assert.equal(f.writes(), before)
  })
}
test("production dispatch requires a separate desired release tag", () => {
  const request = fixture(true).request
  for (const ref of [
    undefined,
    "refs/heads/next",
    "refs/tags/v1.2.3",
    "refs/heads/v1.2.3-desired",
    "refs/tags/v1.2.3-desired-extra",
  ])
    assert.throws(() => assertCanonicalDispatch(request, ref), /approved immutable/)
  assert.doesNotThrow(() => assertCanonicalDispatch(request, "refs/tags/v1.2.3-desired"))
})
