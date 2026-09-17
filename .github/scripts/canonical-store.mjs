import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import {
  canonical,
  hash,
  lockKey,
  mutableFiles,
  runtimeFiles,
  validateCanonicalRequest,
} from "./canonical-release.mjs"

import { canonicalTarget } from "./canonical-target.mjs"

const pin = (object) =>
  object ? { sha256: object.sha256, etag: object.etag, versionId: object.versionId } : null

export function canonicalStore(request, dependencies = {}) {
  validateCanonicalRequest(request, false)
  const target = canonicalTarget(request.target)
  const aws =
    dependencies.aws ??
    ((args) =>
      JSON.parse(
        execFileSync(
          "aws",
          [...args, "--region", request.region, "--output", "json", "--no-cli-pager"],
          {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            maxBuffer: 16 * 1024 * 1024,
          },
        ) || "{}",
      ))
  const directory = mkdtempSync(path.join(tmpdir(), "canonical-release-"))
  const get = async (bucket, key) => {
    try {
      const result = aws([
        "s3api",
        "get-object",
        "--bucket",
        bucket,
        "--key",
        key,
        "--expected-bucket-owner",
        request.accountId,
        path.join(directory, "object"),
      ])
      const bytes = readFileSync(path.join(directory, "object"))
      return { bytes, sha256: hash(bytes), etag: result.ETag, versionId: result.VersionId ?? null }
    } catch (error) {
      if (String(error.stderr).includes("(NoSuchKey)")) return null
      throw new Error(`Cannot observe canonical object ${key}`)
    }
  }
  const put = async (bucket, key, bytes, expected, idempotent = false) => {
    if (idempotent && (await get(bucket, key))?.sha256 === hash(bytes)) return
    writeFileSync(path.join(directory, "upload"), bytes, { mode: 0o600 })
    const type = key.endsWith(".json")
      ? "application/json"
      : key.endsWith(".html")
      ? "text/html; charset=utf-8"
      : key.endsWith(".wasm")
      ? "application/wasm"
      : key.endsWith(".js")
      ? "application/javascript"
      : key.endsWith(".css")
      ? "text/css"
      : key.endsWith(".ttf")
      ? "font/ttf"
      : key.endsWith(".png")
      ? "image/png"
      : key.endsWith(".svg")
      ? "image/svg+xml"
      : key.endsWith(".webp")
      ? "image/webp"
      : "application/octet-stream"
    aws([
      "s3api",
      "put-object",
      "--bucket",
      bucket,
      "--key",
      key,
      "--body",
      path.join(directory, "upload"),
      "--expected-bucket-owner",
      request.accountId,
      "--content-type",
      type,
      "--cache-control",
      key.startsWith("assets/") && !runtimeFiles.includes(key)
        ? "public,max-age=31536000,immutable"
        : "no-cache",
      ...(expected ? ["--if-match", expected.etag] : ["--if-none-match", "*"]),
    ])
  }
  let authorization
  const http = async (url) => {
    const parsed = new URL(url)
    const headers = {}
    if (parsed.origin === new URL(target.frontendUrl).origin) {
      if (!authorization) {
        const ref = request.viewerAuthorization
        if (ref?.service === "cloudfront-kvs") {
          if (
            !new RegExp(
              `^arn:aws:cloudfront::${target.accountId}:key-value-store/[a-f0-9-]+$`,
            ).test(ref.arn) ||
            ref.key !== "basic-auth" ||
            !ref.etag ||
            ref.functionName !== `obsidion-${target.tier}-web-wallet-viewer-request`
          )
            throw new Error("Pin the canonical viewer authorization store")
          const fn = aws([
            "cloudfront",
            "describe-function",
            "--name",
            ref.functionName,
            "--stage",
            "LIVE",
          ])
          if (
            !fn.FunctionSummary?.FunctionConfig?.KeyValueStoreAssociations?.Items?.some(
              (entry) => entry.KeyValueStoreARN === ref.arn,
            )
          )
            throw new Error("Canonical viewer function uses another authorization store")
          const check = () => {
            if (
              aws(["cloudfront-keyvaluestore", "describe-key-value-store", "--kvs-arn", ref.arn])
                .ETag !== ref.etag
            )
              throw new Error("Canonical viewer authorization changed after planning")
          }
          check()
          authorization = aws([
            "cloudfront-keyvaluestore",
            "get-key",
            "--kvs-arn",
            ref.arn,
            "--key",
            ref.key,
          ]).Value
          check()
        } else {
          if (
            ref?.name !== `/obsidion/${target.tier}/web-wallet/CANONICAL_VIEWER_AUTHORIZATION` ||
            !Number.isSafeInteger(ref.version) ||
            ref.version < 1
          )
            throw new Error("Pin the canonical viewer authorization parameter version")
          authorization = aws([
            "ssm",
            "get-parameter",
            "--name",
            `${ref.name}:${ref.version}`,
            "--with-decryption",
          ]).Parameter.Value
        }
      }
      headers.Authorization = authorization
    }
    const response = await (dependencies.fetch ?? fetch)(url, {
      headers,
      signal: AbortSignal.timeout(30000),
      cache: "no-store",
      redirect: "error",
    })
    if (!response.ok)
      throw new Error(`Canonical delivery HTTP ${response.status} at ${parsed.pathname}`)
    return Buffer.from(await response.arrayBuffer())
  }
  const nodeAuthorization = () => {
    const ref = request.nodeAuthorization
    if (!ref) return undefined
    if (
      ref.name !== `/obsidion/${target.tier}/common/AZTEC_NODE_API_KEY` ||
      !Number.isSafeInteger(ref.version) ||
      ref.version < 1 ||
      !ref.url.startsWith("https://") ||
      new URL(ref.url).username ||
      new URL(ref.url).password
    )
      throw new Error("Pin the canonical node authorization URL and parameter version")
    return aws([
      "ssm",
      "get-parameter",
      "--name",
      `${ref.name}:${ref.version}`,
      "--with-decryption",
    ]).Parameter.Value
  }
  const fact = (key) =>
    aws(["ssm", "get-parameter", "--name", `/obsidion/${target.tier}/facts/${key}`]).Parameter.Value
  const environment = async () => {
    if (aws(["sts", "get-caller-identity"]).Account !== request.accountId)
      throw new Error("Canonical AWS account differs")
    const storage = {
      walletBucket: fact("web-wallet/bucket"),
      profileBucket: fact("config-service/bucket"),
      walletDistribution: fact("web-wallet/distribution-id"),
      profileDistribution: fact("config-service/distribution-id"),
    }
    if (!isDeepStrictEqual(storage, request.storage))
      throw new Error("Canonical storage destinations differ")
    const distributions = {}
    for (const [kind, host] of [
      ["wallet", new URL(target.frontendUrl).hostname],
      ["profile", new URL(target.profileUrl).hostname],
    ]) {
      aws([
        "s3api",
        "head-bucket",
        "--bucket",
        storage[`${kind}Bucket`],
        "--expected-bucket-owner",
        request.accountId,
      ])
      const config = aws([
        "cloudfront",
        "get-distribution-config",
        "--id",
        storage[`${kind}Distribution`],
      ]).DistributionConfig
      const origin = config.Origins.Items.find(
        (origin) => origin.Id === config.DefaultCacheBehavior.TargetOriginId,
      )
      if (
        !config.Enabled ||
        !config.Aliases.Items.includes(host) ||
        origin?.DomainName !== `${storage[`${kind}Bucket`]}.s3.${request.region}.amazonaws.com` ||
        (origin.OriginPath ?? "") !== ""
      )
        throw new Error(`Canonical ${kind} distribution selects another origin or host`)
      distributions[kind] = hash(canonical(config))
    }
    const fn = fact("web-wallet/proxy-function")
    const proxy = aws(["lambda", "get-function-configuration", "--function-name", fn])
    const cluster = fact("backend/cluster")
    const api = request.accountService
    if (
      api.cluster !== cluster ||
      fact("services/account-service/url").replace(/\/$/, "") !== api.url
    )
      throw new Error("Canonical account API destination differs")
    const services = aws([
      "ecs",
      "describe-services",
      "--cluster",
      cluster,
      "--services",
      api.service,
    ])
    const service = services.services?.[0]
    if (
      services.failures?.length ||
      !service ||
      service.status !== "ACTIVE" ||
      service.runningCount < 1 ||
      service.pendingCount ||
      service.deployments?.length !== 1
    )
      throw new Error("Canonical account API has no stable running deployment")
    const definition = aws([
      "ecs",
      "describe-task-definition",
      "--task-definition",
      service.taskDefinition,
    ]).taskDefinition
    const tasks = aws([
      "ecs",
      "list-tasks",
      "--cluster",
      cluster,
      "--service-name",
      api.service,
    ]).taskArns
    if (!tasks?.length) throw new Error("Canonical account API has no running tasks")
    const running = aws(["ecs", "describe-tasks", "--cluster", cluster, "--tasks", ...tasks])
    if (
      running.failures?.length ||
      running.tasks?.length !== tasks.length ||
      running.tasks.some(
        (task) =>
          task.taskDefinitionArn !== service.taskDefinition ||
          task.lastStatus !== "RUNNING" ||
          task.containers.some((c) => !c.imageDigest),
      )
    )
      throw new Error("Canonical account API task identity is incomplete")
    const health = JSON.parse(await http(`${api.url}/health`))
    const domain = JSON.parse(await http(`${api.url}/domain/info`))
    if (health.status !== "ok" || health.testMode !== api.testMode)
      throw new Error("Canonical API health or test mode differs")
    const authority = request.authority
    if (
      !authority ||
      String(domain.chainId) !== authority.chainId ||
      domain.registry?.toLowerCase() !== authority.registry?.toLowerCase() ||
      domain.domainOwner?.toLowerCase() !== authority.domainOwner?.toLowerCase() ||
      domain.domainOwnerPubKey?.toLowerCase() !== authority.domainOwnerPublicKey?.toLowerCase()
    )
      throw new Error("Canonical account API registration authority differs")
    if (api.databaseParameter !== `/obsidion/${target.tier}/account-service/DATABASE_URL`)
      throw new Error("Canonical database parameter differs")
    const apiContainer = definition.containerDefinitions.find(
      (container) => container.name === "account-service",
    )
    const values = Object.fromEntries(
      (apiContainer?.environment ?? []).map((entry) => [entry.name, entry.value]),
    )
    if (
      !apiContainer ||
      values.OBSIDION_TIER !== target.tier ||
      values.OBSIDION_SECRETS_SOURCE === "env" ||
      values.ACCOUNT_DATABASE_SCHEMA ||
      values.DATABASE_URL ||
      apiContainer.secrets?.some((entry) => entry.name === "DATABASE_URL")
    )
      throw new Error("Canonical account task does not retain the tier database")
    const database = aws(["ssm", "get-parameter", "--name", api.databaseParameter]).Parameter
    if (database.Type !== "SecureString")
      throw new Error("Canonical database reference is not a secret parameter")
    const registeredAt = new Date(definition.registeredAt)
    if (
      typeof definition.registeredAt !== "string" ||
      !/(Z|[+-]\d{2}:\d{2})$/.test(definition.registeredAt) ||
      Number.isNaN(registeredAt.getTime())
    )
      throw new Error("Canonical account task registration timestamp is invalid")
    const account = {
      taskDefinition: service.taskDefinition,
      definitionSha256: hash(
        canonical({ ...definition, registeredAt: registeredAt.toISOString() }),
      ),
      images: [
        ...new Set(running.tasks.flatMap((task) => task.containers.map((c) => c.imageDigest))),
      ].sort(),
      database: { name: database.Name, version: database.Version },
      health,
      domain,
    }
    return {
      storage,
      distributions,
      proxy: {
        functionName: fn,
        revisionId: proxy.RevisionId,
        codeSha256: proxy.CodeSha256,
        configurationSha256: hash(canonical(proxy)),
      },
      account,
    }
  }
  const observe = async () => {
    const current = await environment()
    const objects = {}
    for (const key of [...mutableFiles, ...runtimeFiles])
      objects[key] = pin(await get(request.storage.walletBucket, key))
    objects.profile = pin(
      await get(request.storage.profileBucket, `profiles/${request.profileId}.json`),
    )
    const lock = await get(request.storage.walletBucket, lockKey)
    const build = await get(request.storage.walletBucket, "build-target.json")
    return {
      environment: current,
      objects,
      lock: pin(lock),
      completion: lock ? JSON.parse(lock.bytes) : null,
      build: build ? JSON.parse(build.bytes) : null,
    }
  }
  const assertEnvironment = async () => {
    const current = await environment()
    if (!isDeepStrictEqual(current, request.before.environment))
      throw new Error("Canonical cloud, proxy or account API changed after planning")
  }
  return {
    get,
    put,
    nodeAuthorization,
    http,
    observe,
    assertEnvironment,
    close: () => rmSync(directory, { recursive: true, force: true }),
    invalidate: async () => {
      for (const [id, paths] of [
        [request.storage.walletDistribution, ["/", ...mutableFiles.map((key) => `/${key}`)]],
        [request.storage.profileDistribution, [`/profiles/${request.profileId}.json`]],
      ])
        aws(["cloudfront", "create-invalidation", "--distribution-id", id, "--paths", ...paths])
    },
    assertDelivery: async (_request, objects) => {
      const deadline = Date.now() + 300000
      for (const object of objects.filter(
        (o) =>
          mutableFiles.includes(o.key) ||
          o.bucket === request.storage.profileBucket ||
          runtimeFiles.includes(o.key),
      )) {
        const url =
          object.bucket === request.storage.profileBucket
            ? request.profileUrl
            : new URL(object.key, request.frontendUrl).href
        while (hash(await http(url)) !== hash(object.bytes)) {
          if (Date.now() >= deadline) throw new Error(`Canonical delivery differs at ${object.key}`)
          await new Promise((resolve) => setTimeout(resolve, 5000))
        }
      }
    },
  }
}
