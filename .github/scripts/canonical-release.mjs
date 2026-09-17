import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
export const contentEtag = (bytes) => `"${createHash("md5").update(bytes).digest("hex")}"`
export const blobKey = (bytes) => `releases/blobs/${hash(bytes)}`
const parallelWrites = 8
export const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`
  return JSON.stringify(value)
}
export const requestId = (request) => hash(canonical(request))
export const mutableFiles = [
  "index.html",
  "bridge.html",
  "build-target.json",
  "passkey-target.json",
  "metrics-target.json",
]
export const runtimeFiles = ["assets/sqlite3.wasm", "assets/sqlite3-opfs-async-proxy.js"]
export const lockKey = "releases/canonical-lock.json"

export function validateCanonicalRequest(request, baseline = true) {
  if (
    request.target !== "canonical-staging" ||
    request.frontendUrl !== "https://wallet.staging.zk.money/" ||
    request.profileId !== "staging-v5" ||
    request.profileUrl !== "https://cdn.staging.zk.money/profiles/staging-v5.json" ||
    request.accountService?.url !== "https://account.staging.zk.money" ||
    request.accountId !== "482881544723" ||
    request.region !== "eu-west-2" ||
    !/^[a-f0-9]{40}$/.test(request.revision) ||
    !/^[a-f0-9]{64}$/.test(request.profileSha256) ||
    request.passkeyEnvironment !== "staging" ||
    request.passkeyRpId !== "staging.zk.money" ||
    request.admissionGate !== true ||
    typeof request.accountService.testMode !== "boolean" ||
    request.proxy?.mode !== "retain"
  )
    throw new Error("Invalid canonical staging destination or identity")
  if (
    request.l1RpcOverrideSha256 !== undefined &&
    !/^[a-f0-9]{64}$/.test(request.l1RpcOverrideSha256)
  )
    throw new Error("Invalid canonical L1 RPC override checksum")
  if (
    request.supersedes !== undefined &&
    (!/^[a-f0-9]{64}$/.test(request.supersedes) ||
      (baseline && request.before?.completion?.requestId !== request.supersedes))
  )
    throw new Error("A residual plan must name the observed release it supersedes")
  if (!request.storage || (baseline && !request.before))
    throw new Error("Canonical release needs a complete observed baseline")
  for (const name of ["walletBucket", "profileBucket", "walletDistribution", "profileDistribution"])
    if (typeof request.storage[name] !== "string" || !request.storage[name])
      throw new Error(`Missing canonical ${name}`)
  for (const key of baseline ? [...mutableFiles, ...runtimeFiles, "profile"] : [])
    if (!request.before.objects?.[key]?.sha256 || !request.before.objects[key].etag)
      throw new Error(`Canonical baseline lacks ${key}`)
}

export function preserveProfile(previous, next) {
  if (
    previous.profileId !== next.profileId ||
    previous.network !== next.network ||
    !isDeepStrictEqual(previous.shared, next.shared)
  )
    throw new Error("Canonical profile scope changed")
  for (const [id, entry] of Object.entries(previous.versions))
    if (!isDeepStrictEqual(entry, next.versions[id]))
      throw new Error(`Historical profile version ${id} changed or disappeared`)
}

export function releaseObjects(request, files, profileBytes) {
  validateCanonicalRequest(request)
  if (hash(profileBytes) !== request.profileSha256)
    throw new Error("Canonical profile checksum differs")
  const profile = JSON.parse(profileBytes)
  if (
    profile.profileId !== request.profileId ||
    profile.current !== request.versionId ||
    profile.network !== "testnet"
  )
    throw new Error("Canonical profile identity differs")
  const version = profile.versions[profile.current]
  if (
    version.oxide?.portal.toLowerCase() !== request.portal.toLowerCase() ||
    version.oxide?.manifestUrl !== request.manifestUrl ||
    version.accountServiceUrl?.replace(/\/$/, "") !== request.accountService.url
  )
    throw new Error("Canonical profile selects another deployment or account API")
  for (const file of [...mutableFiles, ...runtimeFiles])
    if (!files.has(file)) throw new Error(`Canonical bundle lacks ${file}`)
  const passkey = JSON.parse(files.get("passkey-target.json"))
  if (passkey.environment !== request.passkeyEnvironment || passkey.rpId !== request.passkeyRpId)
    throw new Error("Canonical passkey target differs")
  const build = JSON.parse(files.get("build-target.json"))
  if (
    build.sourceRevision !== request.revision ||
    build.profileSnapshotSha256 !== request.profileSha256 ||
    build.desiredRequest !== requestId(request)
  )
    throw new Error("Canonical bundle identity differs")
  if (request.l1RpcOverrideSha256 && build.l1RpcOverrideSha256 !== request.l1RpcOverrideSha256)
    throw new Error("Canonical browser L1 RPC override differs")
  for (const file of runtimeFiles)
    if (hash(files.get(file)) !== request.before.objects[file].sha256)
      throw new Error(
        `Shared SQLite runtime ${file} changed; use versioned runtime URLs before changing this pair`,
      )
  const objects = []
  for (const [key, bytes] of files) {
    if (
      !/^[A-Za-z0-9_@./-]+$/.test(key) ||
      key.split("/").includes("..") ||
      key.startsWith("/") ||
      (!key.startsWith("assets/") && !key.startsWith("fonts/") && !mutableFiles.includes(key))
    )
      throw new Error(`Unreviewed canonical object ${key}`)
    objects.push({
      key,
      bucket: request.storage.walletBucket,
      bytes,
      immutable: !mutableFiles.includes(key),
      before: request.before.objects[key] ?? null,
    })
  }
  objects.push({
    key: `profiles/${request.profileId}.json`,
    bucket: request.storage.profileBucket,
    bytes: profileBytes,
    immutable: false,
    before: request.before.objects.profile,
  })
  const rank = (object) =>
    object.key === "build-target.json"
      ? 4
      : object.key === "index.html"
      ? 3
      : object.key === "bridge.html"
      ? 2
      : object.key.startsWith("profiles/")
      ? 1
      : 0
  return objects.sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key))
}

const matches = (object, expected) =>
  object
    ? object.sha256 === expected?.sha256 &&
      object.etag === expected?.etag &&
      object.versionId === expected?.versionId
    : expected === null

export async function loadCanonicalRelease(request, store) {
  const id = requestId(request)
  const saved = await store.get(request.storage.walletBucket, `releases/requests/${id}.json`)
  if (!saved) return null
  const journal = JSON.parse(saved.bytes)
  if (journal.requestId !== id || !Array.isArray(journal.objects))
    throw new Error("Invalid canonical release journal")
  const files = new Map()
  let profileBytes
  for (const object of journal.objects) {
    if (!/^[a-f0-9]{64}$/.test(object.sha256)) throw new Error("Invalid canonical release checksum")
    const blob = await store.get(request.storage.walletBucket, `releases/blobs/${object.sha256}`)
    if (blob?.sha256 !== object.sha256 || hash(blob.bytes) !== object.sha256)
      throw new Error("Saved canonical release bytes are missing or corrupt")
    if (
      object.bucket === request.storage.profileBucket &&
      object.key === `profiles/${request.profileId}.json`
    )
      profileBytes = blob.bytes
    else if (object.bucket === request.storage.walletBucket && !files.has(object.key))
      files.set(object.key, blob.bytes)
    else throw new Error("Invalid canonical release destination")
  }
  if (!profileBytes) throw new Error("Saved canonical release lacks its profile")
  const checked = releaseObjects(request, files, profileBytes).map(({ bucket, key, bytes }) => ({
    bucket,
    key,
    sha256: hash(bytes),
  }))
  if (!isDeepStrictEqual(checked, journal.objects))
    throw new Error("Saved canonical release inventory differs")
  return { files, profileBytes }
}

async function inParallel(items, work) {
  const queue = [...items]
  await Promise.all(
    Array.from({ length: Math.min(parallelWrites, queue.length) }, async () => {
      while (queue.length) await work(queue.shift())
    }),
  )
}

async function write(store, object, current) {
  const saved = await store.put(object.bucket, object.key, object.bytes, current)
  if (saved?.etag === contentEtag(object.bytes)) return
  const actual = await store.get(object.bucket, object.key)
  if (actual?.sha256 !== hash(object.bytes))
    throw new Error(`Canonical object readback differs: ${object.key}`)
}

async function assertOwner(store, walletBucket, id) {
  const owner = await store.get(walletBucket, lockKey)
  if (!owner || JSON.parse(owner.bytes).requestId !== id)
    throw new Error("Canonical release lost publication ownership")
  return owner
}

async function saveBlobs(store, walletBucket, objects) {
  const saved = await store.list(walletBucket, "releases/blobs/")
  const missing = new Map()
  for (const object of objects)
    if (!saved.has(blobKey(object.bytes))) missing.set(blobKey(object.bytes), object.bytes)
  await inParallel(missing, ([key, bytes]) => store.put(walletBucket, key, bytes, null))
}

async function freshImmutableObjects(store, walletBucket, objects) {
  const published = new Map()
  for (const prefix of ["assets/", "fonts/"])
    for (const [key, entry] of await store.list(walletBucket, prefix)) published.set(key, entry)
  const fresh = []
  for (const object of objects) {
    const entry = published.get(object.key)
    if (!entry) fresh.push(object)
    else if (entry.etag !== contentEtag(object.bytes)) {
      const current = await store.get(object.bucket, object.key)
      if (current?.sha256 !== hash(object.bytes))
        throw new Error(`Canonical object changed outside the request: ${object.key}`)
    }
  }
  return fresh
}

export async function publishCanonical(request, files, profileBytes, store) {
  const id = requestId(request)
  const objects = releaseObjects(request, files, profileBytes)
  await store.assertEnvironment(request)
  const profile = await store.get(
    request.storage.profileBucket,
    `profiles/${request.profileId}.json`,
  )
  if (!profile) throw new Error("Canonical profile disappeared")
  preserveProfile(JSON.parse(profile.bytes), JSON.parse(profileBytes))
  const journalKey = `releases/requests/${id}.json`
  const walletBucket = request.storage.walletBucket
  const journal = {
    requestId: id,
    objects: objects.map(({ bucket, key, bytes }) => ({ bucket, key, sha256: hash(bytes) })),
  }
  const existing = await store.get(walletBucket, journalKey)
  if (existing && !isDeepStrictEqual(JSON.parse(existing.bytes), journal))
    throw new Error("The producer rebuilt different release bytes; save a new request")
  if (!existing) {
    await saveBlobs(store, walletBucket, objects)
    await store.put(walletBucket, journalKey, Buffer.from(canonical(journal)), null)
  }
  let lock = await store.get(walletBucket, lockKey)
  if (lock && JSON.parse(lock.bytes).requestId !== id) {
    if (
      (JSON.parse(lock.bytes).state !== "complete" &&
        request.supersedes !== JSON.parse(lock.bytes).requestId) ||
      !matches(lock, request.before.lock)
    )
      throw new Error("Another canonical release owns publication")
  } else if (!lock && request.before.lock !== null)
    throw new Error("Canonical release ownership changed")
  if (!lock || JSON.parse(lock.bytes).requestId !== id) {
    await store.put(
      walletBucket,
      lockKey,
      Buffer.from(canonical({ requestId: id, state: "pending" })),
      lock,
    )
    lock = await store.get(walletBucket, lockKey)
  }
  const fresh = await freshImmutableObjects(
    store,
    walletBucket,
    objects.filter((object) => object.immutable),
  )
  await inParallel(fresh, (object) => write(store, object, null))
  await assertOwner(store, walletBucket, id)
  for (const object of objects.filter((object) => !object.immutable)) {
    const current = await store.get(object.bucket, object.key)
    const wanted = hash(object.bytes)
    if (current?.sha256 === wanted) continue
    if (!matches(current, object.before))
      throw new Error(`Canonical object changed outside the request: ${object.key}`)
    if (current)
      await store.put(
        walletBucket,
        `releases/rollback/${id}/${object.bucket}/${object.key}`,
        current.bytes,
        null,
        true,
      )
    await write(store, object, current)
  }
  await store.invalidate(request)
  await store.assertDelivery(request, objects)
  const owner = await assertOwner(store, walletBucket, id)
  if (JSON.parse(owner.bytes).state !== "complete")
    await store.put(
      walletBucket,
      lockKey,
      Buffer.from(canonical({ requestId: id, state: "complete" })),
      owner,
    )
  return id
}
