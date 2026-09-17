import { test } from "node:test"
import assert from "node:assert/strict"
import { canonicalStore } from "./canonical-store.mjs"

function fixture() {
  const request = {
    target: "canonical-staging",
    frontendUrl: "https://wallet.staging.zk.money/",
    profileId: "staging-v5",
    profileUrl: "https://cdn.staging.zk.money/profiles/staging-v5.json",
    accountId: "482881544723",
    region: "eu-west-2",
    revision: "a".repeat(40),
    profileSha256: "b".repeat(64),
    passkeyEnvironment: "staging",
    passkeyRpId: "staging.zk.money",
    admissionGate: true,
    proxy: { mode: "retain" },
    storage: {
      walletBucket: "wallet",
      profileBucket: "profile",
      walletDistribution: "wallet-cdn",
      profileDistribution: "profile-cdn",
    },
    accountService: {
      url: "https://account.staging.zk.money",
      testMode: false,
      cluster: "cluster",
      service: "account-service",
      databaseParameter: "/obsidion/staging/account-service/DATABASE_URL",
    },
    authority: {
      chainId: "11155111",
      registry: "0xregistry",
      domainOwner: "0xowner",
      domainOwnerPublicKey: "0xpubkey",
    },
    viewerAuthorization: {
      name: "/obsidion/staging/web-wallet/CANONICAL_VIEWER_AUTHORIZATION",
      version: 3,
    },
  }
  const facts = {
    "web-wallet/bucket": "wallet",
    "config-service/bucket": "profile",
    "web-wallet/distribution-id": "wallet-cdn",
    "config-service/distribution-id": "profile-cdn",
    "web-wallet/proxy-function": "proxy",
    "backend/cluster": "cluster",
    "services/account-service/url": request.accountService.url,
  }
  const state = {
    account: request.accountId,
    proxyRevision: "revision1",
    registeredAt: "2026-09-16T11:46:25.140000-04:00",
    databaseVersion: 2,
    testMode: false,
    status: 200,
    registry: request.authority.registry,
    taskTier: "staging",
    schema: undefined,
    kvsEtag: "reviewed-etag",
  }
  const calls = [],
    requests = []
  const aws = (args) => {
    calls.push(args)
    const command = args.slice(0, 2).join(" ")
    const value = (key) => args[args.indexOf(key) + 1]
    if (command === "cloudfront-keyvaluestore describe-key-value-store") return { ETag: state.kvsEtag }
    if (command === "cloudfront-keyvaluestore get-key") return { Value: "Basic reviewed-secret" }
    if (command === "cloudfront describe-function")
      return {
        FunctionSummary: {
          FunctionConfig: {
            KeyValueStoreAssociations: {
              Items: [{ KeyValueStoreARN: request.viewerAuthorization.arn }],
            },
          },
        },
      }
    if (command === "sts get-caller-identity") return { Account: state.account }
    if (command === "ssm get-parameter") {
      const name = value("--name")
      if (name.includes("CANONICAL_VIEWER_AUTHORIZATION")) return { Parameter: { Value: "Basic reviewed-secret" } }
      if (name === request.accountService.databaseParameter)
        return { Parameter: { Name: name, Version: state.databaseVersion, Type: "SecureString" } }
      const fact = facts[name.replace("/obsidion/staging/facts/", "")]
      assert.ok(fact, name)
      return { Parameter: { Value: fact } }
    }
    if (command === "cloudfront get-distribution-config") {
      const wallet = value("--id") === "wallet-cdn",
        bucket = wallet ? "wallet" : "profile"
      return {
        DistributionConfig: {
          Enabled: true,
          Aliases: { Items: [wallet ? "wallet.staging.zk.money" : "cdn.staging.zk.money"] },
          DefaultCacheBehavior: { TargetOriginId: "s3" },
          Origins: { Items: [{ Id: "s3", DomainName: `${bucket}.s3.eu-west-2.amazonaws.com` }] },
        },
      }
    }
    if (command === "s3api head-bucket") return {}
    if (command === "lambda get-function-configuration")
      return { RevisionId: state.proxyRevision, CodeSha256: "proxy-sha" }
    if (command === "ecs describe-services")
      return {
        services: [
          {
            status: "ACTIVE",
            runningCount: 1,
            pendingCount: 0,
            deployments: [{}],
            taskDefinition: "task:1",
          },
        ],
      }
    if (command === "ecs describe-task-definition")
      return {
        taskDefinition: {
          registeredAt: state.registeredAt,
          containerDefinitions: [
            {
              name: "account-service",
              environment: [
                { name: "OBSIDION_TIER", value: state.taskTier },
                ...(state.schema ? [{ name: "ACCOUNT_DATABASE_SCHEMA", value: state.schema }] : []),
              ],
            },
          ],
        },
      }
    if (command === "ecs list-tasks") return { taskArns: ["task1"] }
    if (command === "ecs describe-tasks")
      return {
        tasks: [
          {
            taskDefinitionArn: "task:1",
            lastStatus: "RUNNING",
            containers: [{ imageDigest: "sha256:image" }],
          },
        ],
      }
    if (command === "s3api get-object") throw Object.assign(new Error("missing"), { stderr: "(NoSuchKey)" })
    throw new Error(`Unexpected command ${command}`)
  }
  const fetch = async (url, options) => {
    requests.push({ url: String(url), options })
    const pathname = new URL(url).pathname
    const body =
      pathname === "/health"
        ? { status: "ok", testMode: state.testMode }
        : pathname === "/domain/info"
        ? {
            chainId: 11155111,
            registry: state.registry,
            domainOwner: "0xowner",
            domainOwnerPubKey: "0xpubkey",
          }
        : {}
    return new Response(JSON.stringify(body), { status: state.status })
  }
  return { request, state, calls, requests, store: canonicalStore(request, { aws, fetch }) }
}

test("retains the canonical account task, database parameter and actual test mode without mutations", async () => {
  const f = fixture()
  try {
    const before = await f.store.observe()
    assert.equal(before.environment.account.database.version, 2)
    assert.equal(before.environment.account.health.testMode, false)
    f.request.before = before
    await f.store.assertEnvironment()
    assert.ok(f.calls.every((args) => !/put|update|delete|deploy|execute/.test(args[1])))
    const database = f.calls.find((args) => args.includes(f.request.accountService.databaseParameter))
    assert.ok(!database.includes("--with-decryption"))
  } finally {
    f.store.close()
  }
})

for (const [name, mutate] of [
  [
    "proxy revision",
    (f) => {
      f.state.proxyRevision = "revision2"
    },
  ],
  [
    "database version",
    (f) => {
      f.state.databaseVersion++
    },
  ],
  [
    "API test mode",
    (f) => {
      f.state.testMode = true
    },
  ],
  [
    "registration authority",
    (f) => {
      f.state.registry = "another-registry"
    },
  ],
  [
    "AWS account",
    (f) => {
      f.state.account = "another-account"
    },
  ],
  [
    "empty generation schema",
    (f) => {
      f.state.schema = "account_new"
    },
  ],
])
  test(`refuses a changed ${name}`, async () => {
    const f = fixture()
    try {
      f.request.before = await f.store.observe()
      mutate(f)
      await assert.rejects(f.store.assertEnvironment())
    } finally {
      f.store.close()
    }
  })

test("uses versioned viewer authorization only for the wallet origin and fails on HTTP 401", async () => {
  const f = fixture()
  try {
    await f.store.http("https://wallet.staging.zk.money/build-target.json")
    await f.store.http(f.request.profileUrl)
    assert.equal(f.requests[0].options.headers.Authorization, "Basic reviewed-secret")
    assert.equal(f.requests[1].options.headers.Authorization, undefined)
    assert.ok(
      f.calls.some(
        (args) => args.includes(`${f.request.viewerAuthorization.name}:3`) && args.includes("--with-decryption"),
      ),
    )
    f.state.status = 401
    await assert.rejects(f.store.http("https://wallet.staging.zk.money/passkey-target.json"), /HTTP 401/)
  } finally {
    f.store.close()
  }
})

for (const changed of [false, true])
  test(`uses the existing viewer store only at its reviewed revision (changed=${changed})`, async () => {
    const f = fixture()
    f.request.viewerAuthorization = {
      service: "cloudfront-kvs",
      arn: "arn:aws:cloudfront::482881544723:key-value-store/7cbfb117-6604-4b06-8fc2-95397487565b",
      key: "basic-auth",
      etag: "reviewed-etag",
      functionName: "obsidion-staging-web-wallet-viewer-request",
    }
    if (changed) f.state.kvsEtag = "changed"
    try {
      if (changed) {
        await assert.rejects(f.store.http("https://wallet.staging.zk.money/build-target.json"), /authorization changed/)
        assert.equal(f.requests.length, 0)
      } else {
        await f.store.http("https://wallet.staging.zk.money/build-target.json")
        assert.equal(f.requests[0].options.headers.Authorization, "Basic reviewed-secret")
        assert.equal(f.calls.filter((args) => args[1] === "describe-key-value-store").length, 2)
      }
    } finally {
      f.store.close()
    }
  })

for (const registeredAt of ["2026-09-16T15:46:25.140000+00:00", "2026-09-16T15:46:25.140Z"]) {
  test(`accepts the same task registration instant as ${registeredAt}`, async () => {
    const f = fixture()
    try {
      f.request.before = await f.store.observe()
      f.state.registeredAt = registeredAt
      await f.store.assertEnvironment()
    } finally {
      f.store.close()
    }
  })
}

for (const registeredAt of ["2026-09-16T15:46:26.140Z", "invalid", undefined]) {
  test(`refuses a changed or invalid task registration timestamp: ${registeredAt}`, async () => {
    const f = fixture()
    try {
      f.request.before = await f.store.observe()
      f.state.registeredAt = registeredAt
      await assert.rejects(f.store.assertEnvironment())
    } finally {
      f.store.close()
    }
  })
}
