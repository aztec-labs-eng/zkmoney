import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import {
  appendFileSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs"
import path from "node:path"
import { gunzipSync } from "node:zlib"
import { isDeepStrictEqual } from "node:util"
import {
  canonical,
  hash,
  lockKey,
  mutableFiles,
  runtimeFiles,
  preserveProfile,
  publishCanonical,
  loadCanonicalRelease,
  requestId,
  validateCanonicalRequest,
} from "./canonical-release.mjs"
import { assertCanonicalDispatch, canonicalTarget } from "./canonical-target.mjs"
import { canonicalStore } from "./canonical-store.mjs"

const request = JSON.parse(process.env.DESIRED_REQUEST)
const operation = process.argv[2]
if (["prepare", "publish"].includes(operation))
  assertCanonicalDispatch(request, process.env.GITHUB_REF)
validateCanonicalRequest(request, !["observe", "compatibility"].includes(operation))
const store = canonicalStore(request)
try {
  if (operation === "compatibility") {
    const directory = mkdtempSync(path.join(tmpdir(), "canonical-preflight-"))
    try {
      const file = path.join(directory, "input.json")
      const profile = JSON.parse(
        gunzipSync(Buffer.from(request.profileGzipBase64, "base64"), {
          maxOutputLength: 1024 * 1024,
        }),
      )
      writeFileSync(
        file,
        JSON.stringify({
          profile,
          artifacts: request.artifacts,
          portal: request.portal,
          manifestUrl: request.manifestUrl,
          profileId: request.profileId,
          network: canonicalTarget(request.target).network,
          nodeUrl: request.nodeAuthorization?.url,
        }),
        { mode: 0o600 },
      )
      const result = execFileSync(
        "pnpm",
        ["--filter", "@obsidion/backend", "exec", "tsx", "scripts/canonical-preflight.ts", file],
        {
          encoding: "utf8",
          maxBuffer: 1024 * 1024,
          env: { ...process.env, DESIRED_AZTEC_API_KEY: store.nodeAuthorization() ?? "" },
        },
      )
      const line = result.split("\n").find((line) => line.startsWith("CANONICAL_PREFLIGHT="))
      if (!line) throw new Error("Missing canonical compatibility result")
      console.log(`CANONICAL_RESULT=${line.slice("CANONICAL_PREFLIGHT=".length)}`)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  } else if (operation === "observe") {
    const observed = await store.observe()
    for (const key of ["build-target.json", "passkey-target.json"])
      if (
        hash(await store.http(new URL(key, request.frontendUrl))) !== observed.objects[key]?.sha256
      )
        throw new Error(`Canonical stored and delivered ${key} differ`)
    console.log(`CANONICAL_RESULT=${JSON.stringify(observed)}`)
  } else {
    const id = requestId(request)
    if (
      operation !== "inspect" &&
      (id !== process.env.DESIRED_REQUEST_ID || request.revision !== process.env.GITHUB_SHA)
    )
      throw new Error("Canonical request revision or identity differs")
    const profileBytes = gunzipSync(Buffer.from(request.profileGzipBase64, "base64"), {
      maxOutputLength: 1024 * 1024,
    })
    if (hash(profileBytes) !== request.profileSha256)
      throw new Error("Canonical profile checksum differs")
    const observed = await store.observe()
    if (!isDeepStrictEqual(observed.environment, request.before.environment))
      throw new Error("Canonical environment changed")
    const journal = await store.get(request.storage.walletBucket, `releases/requests/${id}.json`)
    const recorded = journal ? JSON.parse(journal.bytes) : null
    const ownership = observed.completion?.requestId === id
    const recoverable =
      Object.entries(observed.objects).every(([name, object]) => {
        if (isDeepStrictEqual(object, request.before.objects[name])) return true
        const bucket =
          name === "profile" ? request.storage.profileBucket : request.storage.walletBucket
        const key = name === "profile" ? `profiles/${request.profileId}.json` : name
        return (
          ownership &&
          recorded?.requestId === id &&
          recorded.objects.some(
            (entry) =>
              entry.bucket === bucket && entry.key === key && entry.sha256 === object?.sha256,
          )
        )
      }) &&
      (ownership || isDeepStrictEqual(observed.lock, request.before.lock))
    if (!recoverable) throw new Error("Canonical publication changed outside the saved release")
    const complete =
      observed.completion?.state === "complete" &&
      ownership &&
      observed.build?.desiredRequest === id &&
      observed.build?.sourceRevision === request.revision &&
      observed.build?.profileSnapshotSha256 === request.profileSha256 &&
      observed.objects.profile?.sha256 === request.profileSha256
    if (operation === "inspect") {
      if (complete) {
        const saved = await loadCanonicalRelease(request, store)
        if (!saved) throw new Error("Completed canonical release lacks its journal")
        for (const entry of recorded.objects) {
          if ((await store.get(entry.bucket, entry.key))?.sha256 !== entry.sha256)
            throw new Error(`Canonical release object differs at ${entry.key}`)
        }
        for (const key of [...mutableFiles, ...runtimeFiles])
          if (
            hash(await store.http(new URL(key, request.frontendUrl))) !==
            observed.objects[key]?.sha256
          )
            throw new Error(`Canonical delivery differs at ${key}`)
        if (hash(await store.http(request.profileUrl)) !== request.profileSha256)
          throw new Error("Canonical profile delivery differs")
      }
      console.log(`CANONICAL_RESULT=${JSON.stringify({ complete, recoverable, observed })}`)
    } else if (operation === "prepare") {
      execFileSync(process.execPath, [".github/scripts/canonical-wallet.mjs", "compatibility"], {
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 1024 * 1024,
      })
      preserveProfile(JSON.parse(await store.http(request.profileUrl)), JSON.parse(profileBytes))
      const profile = JSON.parse(profileBytes)
      const beforeProfile = JSON.parse(await store.http(request.profileUrl))
      if (
        beforeProfile.current !== profile.current &&
        request.before.build?.profileCompatibility !== "history-v1"
      )
        throw new Error(
          "Deploy a history-compatible wallet before changing the canonical profile current version",
        )
      writeFileSync("desired-profile.json", profileBytes, { mode: 0o600 })
      const values = {
        VITE_CONFIG_PROFILE_SNAPSHOT: path.resolve("desired-profile.json"),
        VITE_CONFIG_PROFILE_SHA256: request.profileSha256,
        VITE_DESIRED_REQUEST: id,
        VITE_CONFIG_PROFILE_URL: request.profileUrl,
        VITE_CONFIG_EXPECTED_PROFILE_ID: request.profileId,
        VITE_SITE_ORIGIN: request.frontendUrl,
        DESIRED_FRONTEND_TARGET: request.target,
        DESIRED_L1_RPC_OVERRIDE_SHA256: request.l1RpcOverrideSha256 ?? "",
        VITE_CLASS_ARTIFACT_CATALOG: canonical(request.artifacts ?? {}),
        DESIRED_ACCOUNT_TEST_MODE: String(request.accountService.testMode),
      }
      const nodeKey = store.nodeAuthorization()
      if (nodeKey) {
        if (process.env.GITHUB_ACTIONS === "true") console.log(`::add-mask::${nodeKey}`)
        if (/[\r\n]/.test(nodeKey)) throw new Error("Invalid node credential")
        values.VITE_NODE_API_KEY = nodeKey
      }
      appendFileSync(
        process.env.GITHUB_ENV,
        Object.entries(values)
          .map(([name, value]) => `${name}=${value}\n`)
          .join(""),
      )
    } else if (operation === "publish") {
      execFileSync(process.execPath, [".github/scripts/canonical-wallet.mjs", "compatibility"], {
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 1024 * 1024,
      })
      const files = new Map()
      const dist = path.resolve("packages/web-wallet/dist")
      const visit = (directory) => {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const file = path.join(directory, entry.name)
          if (entry.isSymbolicLink()) throw new Error("Canonical bundle contains a symbolic link")
          if (entry.isDirectory()) visit(file)
          else if (entry.isFile()) files.set(path.relative(dist, file), readFileSync(file))
        }
      }
      const saved = await loadCanonicalRelease(request, store)
      if (!saved) visit(dist)
      await publishCanonical(
        request,
        saved?.files ?? files,
        saved?.profileBytes ?? profileBytes,
        store,
      )
      console.log(`CANONICAL_RESULT=${JSON.stringify({ complete: true, requestId: id })}`)
    } else throw new Error("Unknown canonical release operation")
  }
} finally {
  store.close()
}
