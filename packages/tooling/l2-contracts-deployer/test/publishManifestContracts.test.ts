/**
 * The contracts publish merges an envelope written by another process. Everything asserted here is
 * the boundary between them: a version composed from a stale, foreign, or shapeless envelope is
 * indistinguishable from a good one once it reaches the store.
 */
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const PROFILE_SCRIPTS = join(REPO_ROOT, "packages/tooling/deployctl/bash/config_profile")

const TARGET = "staging"
const STAGING = JSON.parse(readFileSync(join(REPO_ROOT, "targets/staging.json"), "utf8"))
const NETWORK = STAGING.network
const SLOT = "0.0.3"
const SHA = "a".repeat(40)
const MANIFEST_URL = "https://env-registry.example/staging.v4.json"
// The Portals the staging target names: DAI, Sky's savings, the Steakhouse vault's and WETH's.
const stagingSavings = (conversion: string) =>
  STAGING.portals.savings.find((entry: { conversion: string }) => entry.conversion === conversion)
const PORTAL = STAGING.portals.main[0]
const TIMESTAMP = "2026-08-19T12:00:00Z"
const PROFILE = `${TARGET}-v5.json`
const SKY_PORTAL = stagingSavings("DaiUsds").portal
const VAULT_PORTAL = stagingSavings("Psm").portal
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const SUSDS = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"
const STEAKUSDC = "0xbeef088055857739C12CD3765F20b7679Def0f51"
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
// The live v6-staging WETH bridge, not the target's portal, so a mistyped target fails.
const WETH_PORTAL = "0xf8C85A40C4ef394a680ED22972fbF68861c070A3"
const OXIDE_SHA = "d".repeat(40)
const NAME_PORTAL_RECIPIENT = "0x" + "4c".repeat(32)

const address = (byte: string) => "0x" + byte.repeat(20)
const bridge = (key: string, portal: string, token: string) => ({
  key,
  bridgeId: `brg-${key}-v6`,
  token,
  underlying: token,
  portal,
  l2Token: "0x" + key.length.toString(16).padStart(2, "0").repeat(32),
})
// The executor a holding moves through.
const MULTISTEP_FEATURE = {
  project: "multistep",
  bridges: {},
  contracts: {
    multiStepExecutor: address("e7"),
    erc4626Adapter: address("a1"),
    portalDepositAdapter: address("a2"),
    skyConverterAdapter: address("a3"),
    makerPsmAdapter: address("a4"),
    uniswapV3Adapter: address("a5"),
  },
}
/** A manifest of one deployment, as Oxide publishes it, written to `file`. */
const writeManifest = (
  file: string,
  deployment: { label: string; updatedAt: string; rollupVersion: string; chainId: string },
  bridges: readonly object[],
  features: Record<string, unknown>,
) =>
  writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: "5",
      deployments: [
        {
          ...deployment,
          gitSha: OXIDE_SHA,
          deployedAt: TIMESTAMP,
          enclaveUrl: "https://enclave.example/rpc",
          feeToken: DAI,
          bridges,
          features,
        },
      ],
    }),
  )

const envelope = (overrides: Record<string, unknown> = {}) => ({
  network: NETWORK,
  slot: SLOT,
  gitSha: SHA,
  oxide: { manifestUrl: MANIFEST_URL, portal: PORTAL, timestamp: TIMESTAMP },
  contracts: {
    accountFactory: { address: "0x" + "f1".repeat(20) },
    claimFpc: {
      address: "0x" + "0c".repeat(32),
      classId: "0x" + "1c".repeat(32),
      meta: {
        configHash: "0x" + "3c".repeat(32),
        policyManifest: { version: 1, entries: [] },
        namePortalRecipient: NAME_PORTAL_RECIPIENT,
      },
    },
    paylinkDirect: { classId: "0x" + "2c".repeat(32) },
  },
  ...overrides,
})

let dir: string
let outDir: string
let slicePath: string

const stub = (path: string, body: string) => {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`)
  chmodSync(path, 0o755)
}

const runPublish = (overrides: Record<string, string | undefined> = {}, target = TARGET) => {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    MANIFEST_AZTEC_VERSION: "v5",
    MANIFEST_DIR: outDir,
    MANIFEST_SLICE_PATH: slicePath,
    OXIDE_MANIFEST_URL: MANIFEST_URL,
    OXIDE_PORTAL: PORTAL,
    READ_SSM_FACTS_BIN: join(dir, "bin", "read-ssm-facts.sh"),
    DEPLOY_TARGETS_DIR: join(dir, "targets"),
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    ...overrides,
  }
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(merged)) {
    if (value !== undefined) env[key] = value
  }
  return spawnSync("bash", [join(PROFILE_SCRIPTS, "compose_contracts_slice.sh"), target, SHA], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
  })
}

const write = (value: unknown) =>
  writeFileSync(slicePath, typeof value === "string" ? value : JSON.stringify(value))

const composed = () => JSON.parse(readFileSync(join(outDir, PROFILE), "utf8"))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "publish-manifest-"))
  outDir = join(dir, "profiles")
  slicePath = join(dir, "run", "contracts.json")
  mkdirSync(join(dir, "bin"))
  mkdirSync(dirname(slicePath))
  // The store facts resolve to NONE, so the compose starts from a skeleton and never touches S3;
  // any aws call at all would mean the publish reached past the boundary under test.
  stub(join(dir, "bin", "read-ssm-facts.sh"), "echo NONE\necho NONE")
  stub(join(dir, "bin", "aws"), 'echo "unexpected aws call: $*" >&2\nexit 1')
  serveStaging()
})

/**
 * Serves the staging target's manifest, which the publish reads to check the target's holdings:
 * the DAI entry as the deploy read it, the savings Portals the target names, and under `features`
 * the executor their moves run through.
 */
const serveStaging = () => {
  const manifest = join(dir, "staging.json")
  writeManifest(
    manifest,
    {
      label: "v12",
      updatedAt: TIMESTAMP,
      rollupVersion: STAGING.shared.rollupVersion,
      chainId: String(STAGING.l1ChainId),
    },
    [
      bridge("dai", PORTAL, DAI),
      bridge("susds", SKY_PORTAL, SUSDS),
      bridge("steakusdc", VAULT_PORTAL, STEAKUSDC),
      bridge("weth", WETH_PORTAL, WETH),
    ],
    { "fea-multistep": MULTISTEP_FEATURE },
  )
  stub(
    join(dir, "bin", "curl"),
    `[ "\${@: -1}" = "${MANIFEST_URL}" ] || { echo "unexpected curl: $*" >&2; exit 1; }\ncat "${manifest}"`,
  )
}

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("contracts publish: the envelope must be there", () => {
  it("refuses when no path was handed over", () => {
    write(envelope())
    const { status, stderr } = runPublish({ MANIFEST_SLICE_PATH: undefined })

    expect(status).not.toBe(0)
    expect(stderr).toContain("MANIFEST_SLICE_PATH")
  })

  it("refuses when the deploy wrote nothing", () => {
    const { status, stderr } = runPublish()

    expect(status).not.toBe(0)
    expect(stderr).toContain(slicePath)
    expect(existsSync(join(outDir, PROFILE))).toBe(false)
  })
})

describe("contracts publish: the envelope must have contracts in it", () => {
  const rejected: Array<[string, unknown]> = [
    ["truncated json", '{"network":"testnet","contracts":'],
    ["contracts null", envelope({ contracts: null })],
    ["contracts absent", (({ contracts: _, ...rest }) => rest)(envelope())],
    ["contracts a string", envelope({ contracts: "0xdeadbeef" })],
    ["contracts empty", envelope({ contracts: {} })],
    ["oxide.timestamp absent", envelope({ oxide: { manifestUrl: MANIFEST_URL, portal: PORTAL } })],
    [
      "oxide.gitSha not a full sha",
      envelope({
        oxide: { manifestUrl: MANIFEST_URL, portal: PORTAL, timestamp: TIMESTAMP, gitSha: "local" },
      }),
    ],
    [
      "claimFpc without its config meta",
      envelope({
        contracts: {
          accountFactory: { address: "0x" + "f1".repeat(20) },
          claimFpc: { address: "0x" + "0c".repeat(32), classId: "0x" + "1c".repeat(32) },
        },
      }),
    ],
    [
      "claimFpc meta without policyManifest",
      envelope({
        contracts: {
          accountFactory: { address: "0x" + "f1".repeat(20) },
          claimFpc: {
            address: "0x" + "0c".repeat(32),
            classId: "0x" + "1c".repeat(32),
            meta: {
              configHash: "0x" + "3c".repeat(32),
              namePortalRecipient: NAME_PORTAL_RECIPIENT,
            },
          },
        },
      }),
    ],
    [
      "claimFpc meta without the NamePortal's recipient",
      envelope({
        contracts: {
          accountFactory: { address: "0x" + "f1".repeat(20) },
          claimFpc: {
            address: "0x" + "0c".repeat(32),
            classId: "0x" + "1c".repeat(32),
            meta: { configHash: "0x" + "3c".repeat(32), policyManifest: { version: 1 } },
          },
        },
      }),
    ],
    [
      "a NamePortal recipient that is an L1 address",
      envelope({
        contracts: {
          accountFactory: { address: "0x" + "f1".repeat(20) },
          claimFpc: {
            address: "0x" + "0c".repeat(32),
            classId: "0x" + "1c".repeat(32),
            meta: {
              configHash: "0x" + "3c".repeat(32),
              policyManifest: { version: 1 },
              namePortalRecipient: "0x" + "4c".repeat(20),
            },
          },
        },
      }),
    ],
    [
      "a claimFpc address with a trailing newline",
      envelope({
        contracts: {
          accountFactory: { address: "0x" + "f1".repeat(20) },
          claimFpc: {
            address: "0x" + "0c".repeat(32) + "\n",
            classId: "0x" + "1c".repeat(32),
            meta: {
              configHash: "0x" + "3c".repeat(32),
              policyManifest: { version: 1 },
              namePortalRecipient: NAME_PORTAL_RECIPIENT,
            },
          },
        },
      }),
    ],
    // Two documents in one file: the merge reads the first, so the second must not be what
    // decides whether the file is acceptable.
    [
      "a second document hiding a bad first one",
      JSON.stringify(envelope({ contracts: null })) + JSON.stringify(envelope()),
    ],
  ]

  for (const [label, value] of rejected) {
    it(`aborts on ${label}`, () => {
      write(value)
      const { status, stderr } = runPublish()

      expect(status).not.toBe(0)
      expect(stderr).toContain("malformed")
      expect(existsSync(join(outDir, PROFILE))).toBe(false)
    })
  }
})

describe("contracts publish: the envelope must describe this deployment", () => {
  const foreign: Array<[string, Record<string, unknown>]> = [
    ["network", { network: NETWORK === "mainnet" ? "testnet" : "mainnet" }],
    ["slot", { slot: "0.0.2" }],
    ["gitSha", { gitSha: "b".repeat(40) }],
    [
      "oxide.manifestUrl",
      {
        oxide: {
          manifestUrl: "https://elsewhere.example/x.json",
          portal: PORTAL,
          timestamp: TIMESTAMP,
        },
      },
    ],
    [
      "oxide.portal",
      { oxide: { manifestUrl: MANIFEST_URL, portal: "0x" + "1".repeat(40), timestamp: TIMESTAMP } },
    ],
  ]

  for (const [field, override] of foreign) {
    it(`aborts when ${field} belongs to another deployment`, () => {
      write(envelope(override))
      const { status, stderr } = runPublish()

      expect(status).not.toBe(0)
      expect(stderr).toContain(field)
      expect(existsSync(join(outDir, PROFILE))).toBe(false)
    })
  }
})

describe("contracts publish: composition", () => {
  it("takes contracts from the envelope and pins the entry the deploy read", () => {
    // An older deploy's envelope still carries the zkJWT vkey hash; no profile version takes it.
    write(envelope({ vkeys: { zkJwtVkeyHash: "0x" + "2e".repeat(32) } }))
    const { status, stderr } = runPublish()
    expect(status, stderr).toBe(0)

    const version = composed().versions["0.1.0"]
    expect(version.contracts).toEqual(envelope().contracts)
    expect(version).not.toHaveProperty("vkeys")
    expect(version.oxide).toEqual({ manifestUrl: MANIFEST_URL, portal: PORTAL })
  })

  it("names the recipient of the NamePortal's messages that the ClaimFPC was configured with", () => {
    write(envelope())
    const { status, stderr } = runPublish()
    expect(status, stderr).toBe(0)

    expect(composed().versions["0.1.0"].namePortalRecipient).toBe(NAME_PORTAL_RECIPIENT)
  })

  it("pins the entry's commit too when the envelope names one", () => {
    const oxideSha = "b".repeat(40)
    write(
      envelope({
        oxide: {
          manifestUrl: MANIFEST_URL,
          portal: PORTAL,
          timestamp: TIMESTAMP,
          gitSha: oxideSha,
        },
      }),
    )
    const { status, stderr } = runPublish()
    expect(status, stderr).toBe(0)
    expect(composed().versions["0.1.0"].oxide).toEqual({
      manifestUrl: MANIFEST_URL,
      portal: PORTAL,
      expectedGitSha: oxideSha,
    })
  })

  it("publishes an envelope without an accountFactory entry — the factory is oxide's", () => {
    const doc = envelope()
    delete (doc.contracts as Record<string, unknown>).accountFactory
    write(doc)
    const { status, stderr } = runPublish()
    expect(status, stderr).toBe(0)
    expect(composed().versions["0.1.0"].contracts).not.toHaveProperty("accountFactory")
  })

  it("does not merge envelope metadata into the profile", () => {
    write(envelope())
    expect(runPublish().status).toBe(0)

    const version = composed().versions["0.1.0"]
    expect(version).not.toHaveProperty("network")
    expect(version).not.toHaveProperty("slot")
    // The target's own portals, holdings and Invest assets are profile fields, not envelope metadata.
    const fromTarget = ["holdings", "portals", "invest", "investCopy"].filter(
      (field) => field in STAGING,
    )
    expect(Object.keys(version).sort()).toEqual(
      [
        "assets",
        "contracts",
        "deployedAt",
        "gitSha",
        "holdingCopy",
        "namePortalRecipient",
        "oxide",
        "schemaVersion",
        ...fromTarget,
      ].sort(),
    )
  })
})

describe("contracts publish: the target's portals and holdings", () => {
  // The committed prod target, against a manifest built from the portals it names.
  const prod = JSON.parse(readFileSync(join(REPO_ROOT, "targets/prod.json"), "utf8"))
  const PROD_URL = "https://oxide.example/v6/v6-prod/releases.json"
  const [DAI_PORTAL] = prod.portals.main
  const SKY = "fea-sky-v6"
  const savings = (id: string) =>
    prod.portals.savings.find((entry: { id: string }) => entry.id === id)
  const vault = savings("steakhouse-usdc")
  // The live v6-prod manifest's bridges, not the target's portals, so a mistyped target fails.
  const LIVE = {
    dai: { portal: "0xCB99C58Fe81Ae6b2cB4835e46F7b703745879042", token: DAI },
    susds: { portal: "0x2EbFEE284bABf94869FAC44BC85eDb3C34e536D8", token: SUSDS },
    steakusdc: {
      portal: "0x4a29C4b0ED569621f0B38Aa2EF7633A950207bDf",
      token: "0xbeef088055857739C12CD3765F20b7679Def0f51",
    },
    weth: { portal: "0x1343b7E36E0B1aA3d6682BCB772196e24363e416", token: WETH },
  }
  const BRIDGES = Object.entries(LIVE).map(([key, { portal, token }]) => bridge(key, portal, token))
  const FEATURES = { "fea-multistep-v6": MULTISTEP_FEATURE }
  const serve = ({
    bridges = BRIDGES,
    features = FEATURES as Record<string, unknown>,
    updatedAt = TIMESTAMP,
  } = {}) => {
    const manifest = join(dir, "v6-prod.json")
    writeManifest(
      manifest,
      { label: "v6", updatedAt, chainId: "1", rollupVersion: prod.shared.rollupVersion },
      bridges,
      features,
    )
    stub(
      join(dir, "bin", "curl"),
      `[ "\${@: -1}" = "${PROD_URL}" ] || { echo "unexpected curl: $*" >&2; exit 1; }\ncat "${manifest}"`,
    )
  }
  const composeProd = () => {
    write(
      envelope({
        network: prod.network,
        oxide: {
          manifestUrl: PROD_URL,
          portal: DAI_PORTAL,
          timestamp: TIMESTAMP,
          gitSha: OXIDE_SHA,
        },
      }),
    )
    return runPublish(
      { MANIFEST_AZTEC_VERSION: "v6", OXIDE_MANIFEST_URL: PROD_URL, OXIDE_PORTAL: DAI_PORTAL },
      "prod",
    )
  }
  const prodProfile = () => JSON.parse(readFileSync(join(outDir, "prod-v6.json"), "utf8"))
  const prodVersion = () => {
    const profile = prodProfile()
    return profile.versions[profile.current]
  }

  it("writes them as the target has them once the pinned deployment carries them", () => {
    serve()
    const { status, stderr } = composeProd()
    expect(status, stderr).toBe(0)
    const version = prodVersion()
    expect(version.portals).toEqual(prod.portals)
    expect(version.holdings).toEqual(prod.holdings)
    expect(version.holdingCopy).toEqual(prod.holdingCopy)
  })

  // The compose takes a named vault's conversion on the target's word; nothing else checks it.
  it("routes each savings vault from the DAI portal through its token's conversion", () => {
    expect(prod.portals.savings).toEqual([
      { id: SKY, portal: LIVE.susds.portal, base: LIVE.dai.portal, conversion: "DaiUsds" },
      {
        id: "steakhouse-usdc",
        portal: LIVE.steakusdc.portal,
        base: LIVE.dai.portal,
        conversion: "Psm",
      },
    ])
  })

  it("composes a version the profile validator accepts", () => {
    serve()
    expect(composeProd().status).toBe(0)
    const profile = prodProfile()
    profile.versions[profile.current] = {
      ...prodVersion(),
      nodeUrl: "https://node.example",
      l1RpcUrl: prod.l1RpcUrl,
      accountServiceUrl: "https://account.example",
      zkmoneyApiUrl: "https://api.example",
      paylinkDomain: "https://paylink.example",
    }
    mkdirSync(join(dir, "full"))
    const file = join(dir, "full", "prod-v6.json")
    writeFileSync(file, JSON.stringify(profile))
    const { status, stdout, stderr } = spawnSync(
      "pnpm",
      ["--dir", "packages/backend/config-service", "--silent", "validate", file],
      { cwd: REPO_ROOT, encoding: "utf8" },
    )
    expect(status, stdout + stderr).toBe(0)
  })

  it("refuses a savings portal the pinned deployment lacks", () => {
    serve({ bridges: BRIDGES.filter(({ key }) => key !== "steakusdc") })
    const { status, stderr } = composeProd()
    expect(status).toBe(1)
    expect(stderr).toContain("holdings do not fit")
    expect(stderr).toContain(
      `savings portal ${vault.id}'s portal ${vault.portal} is no bridge of v6`,
    )
  })

  it("refuses a savings portal whose conversion the deployment's executor has no adapter for", () => {
    const { skyConverterAdapter: _, ...contracts } = MULTISTEP_FEATURE.contracts
    serve({ features: { "fea-multistep-v6": { ...MULTISTEP_FEATURE, contracts } } })
    const { status, stderr } = composeProd()
    expect(status).toBe(1)
    expect(stderr).toContain(
      `holding ${SKY} is refused: holding.unusableAddress fea-multistep-v6 skyConverterAdapter`,
    )
  })

  it("refuses a manifest republished since the contracts deploy read it", () => {
    serve({ updatedAt: "2026-08-20T12:00:00Z" })
    const { status, stderr } = composeProd()
    expect(status).toBe(1)
    expect(stderr).toContain("since the contracts deploy read it")
  })
})

describe("publish: the store accepts only what the validator accepts", () => {
  const runProfileScript = (
    script: string,
    overrides: Record<string, string | undefined> = {},
    target = TARGET,
  ) => {
    const merged: Record<string, string | undefined> = {
      ...process.env,
      MANIFEST_AZTEC_VERSION: "v5",
      MANIFEST_DIR: outDir,
      READ_SSM_FACTS_BIN: join(dir, "bin", "read-ssm-facts.sh"),
      DEPLOY_TARGETS_DIR: join(dir, "targets"),
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      ...overrides,
    }
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(merged)) {
      if (value !== undefined) env[key] = value
    }
    return spawnSync("bash", [join(PROFILE_SCRIPTS, script), target, SHA], {
      cwd: REPO_ROOT,
      env,
      encoding: "utf8",
    })
  }
  const runPublishVersion = (overrides?: Record<string, string | undefined>, target?: string) =>
    runProfileScript("publish_config_profile.sh", overrides, target)
  const runPromote = (overrides?: Record<string, string | undefined>, target?: string) =>
    runProfileScript("promote_config_profile.sh", overrides, target)

  it("refuses a composed document whose only entry is missing a layer's slice", () => {
    write(envelope())
    expect(runPublish().status).toBe(0)

    const { status, stderr } = runPublishVersion()

    expect(status).not.toBe(0)
    expect(stderr).toContain("refusing to publish")
  })

  describe("the store protocol: version objects are create-only, current.json is a copy", () => {
    const VERSION_KEY = "profiles/v5/0.1.0.json"
    const CURRENT_KEY = "profiles/v5/current.json"
    // A testnet profile: the store protocol does not depend on the network, and a mainnet profile
    // would make the publish probe its L1 RPC live.
    const fullProfile = () => ({
      profileId: `${TARGET}-v5`,
      network: "testnet",
      publishedAt: "2026-08-13T00:00:00Z",
      shared: { l1ChainId: 11155111, xmtpEnv: "dev", rollupVersion: "1821665230" },
      current: "0.1.0",
      versions: {
        "0.1.0": {
          schemaVersion: "1",
          gitSha: SHA,
          deployedAt: "2026-08-19T08:11:59Z",
          nodeUrl: "https://node.example",
          l1RpcUrl: "https://l1.example",
          accountServiceUrl: "https://account.example",
          zkmoneyApiUrl: "https://api.example",
          paylinkDomain: "https://paylink.example",
          oxide: { manifestUrl: MANIFEST_URL, portal: PORTAL },
          contracts: {
            claimFpc: envelope().contracts.claimFpc,
            paylinkDirect: envelope().contracts.paylinkDirect,
          },
        },
      },
    })
    // The same version, published a day earlier: the shape of a same-commit re-run.
    const republished = () => ({ ...fullProfile(), publishedAt: "2026-08-12T00:00:00Z" })
    const recorded = (name: string) =>
      existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : ""

    /**
     * The stubbed store. head-object answers from `state`, and flips to present once a put-object
     * succeeds, as S3 would, which also stores the body; get-object hands back `stored` rendered the
     * way the publish renders its own file, so byte identity is decided by content alone. Every
     * write records its argv.
     */
    const stubStore = ({
      state,
      owner = SHA,
      stored = fullProfile(),
      put = "ok",
    }: {
      state: "present" | "absent"
      owner?: string
      stored?: unknown
      put?: "ok" | "conflict" | "denied"
    }) => {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(dir, "store.json"), JSON.stringify(stored))
      stub(join(dir, "bin", "read-ssm-facts.sh"), "echo test-bucket\necho DIST1")
      stub(
        join(dir, "bin", "aws"),
        `case "$1 $2" in
  "s3api head-object")
    if [ "${state}" = present ] || [ -e "${dir}/written" ]; then
      echo '{"ETag":"\\"etag-1\\"","Metadata":{"gitsha":"${owner}"}}'; exit 0
    fi
    echo "An error occurred (404) when calling the HeadObject operation: Not Found" >&2; exit 254 ;;
  "s3api get-object") jq . "${dir}/store.json" > "\${@: -1}" ;;
  "s3api put-object")
    printf '%s\\n' "$@" > "${dir}/put-args"
    if [ "${put}" = conflict ]; then echo "An error occurred (PreconditionFailed) when calling the PutObject operation: At least one of the pre-conditions you specified did not hold" >&2; exit 254; fi
    if [ "${put}" = denied ]; then echo "An error occurred (AccessDenied) when calling the PutObject operation: Access Denied" >&2; exit 254; fi
    while [ $# -gt 0 ]; do [ "$1" = --body ] && cp "$2" "${dir}/store.json"; shift; done
    touch "${dir}/written" ;;
  "s3api copy-object") printf '%s\\n' "$@" > "${dir}/copy-args" ;;
  "cloudfront create-invalidation") printf '%s\\n' "$@" >> "${dir}/invalidations"; echo I-1 ;;
  "cloudfront wait") printf '%s\\n' "$@" > "${dir}/wait-args" ;;
  *) echo "unexpected aws call: $*" >&2; exit 1 ;;
esac`,
      )
      writeFileSync(join(outDir, PROFILE), JSON.stringify(fullProfile()))
    }

    it("creates the version object with If-None-Match and this commit's gitsha when the store has none", () => {
      stubStore({ state: "absent" })
      const { status, stderr, stdout } = runPublishVersion()
      expect(status, stderr).toBe(0)
      expect(recorded("put-args")).toContain(`--key\n${VERSION_KEY}`)
      expect(recorded("put-args")).toContain("--if-none-match\n*")
      expect(recorded("put-args")).toContain(`--metadata\ngitsha=${SHA}`)
      expect(stdout).toContain(`published s3://test-bucket/${VERSION_KEY}`)
      expect(existsSync(join(dir, "invalidations"))).toBe(false)
      expect(existsSync(join(dir, "copy-args"))).toBe(false)
    })

    it("leaves an identical version object alone", () => {
      stubStore({ state: "present" })
      const { status, stderr, stdout } = runPublishVersion()
      expect(status, stderr).toBe(0)
      expect(existsSync(join(dir, "put-args"))).toBe(false)
      expect(stdout).toContain(`unchanged s3://test-bucket/${VERSION_KEY}`)
      expect(existsSync(join(dir, "invalidations"))).toBe(false)
    })

    it("corrects this commit's version with If-Match on the ETag it read, then waits for the edge to drop the old body", () => {
      stubStore({ state: "present", stored: republished() })
      const { status, stderr } = runPublishVersion()
      expect(status, stderr).toBe(0)
      expect(recorded("put-args")).toContain('--if-match\n"etag-1"')
      expect(recorded("invalidations")).toContain(`--paths\n/${VERSION_KEY}`)
      expect(recorded("wait-args")).toContain("invalidation-completed")
      expect(recorded("wait-args")).toContain("--id\nI-1")
    })

    it("refuses to promote a version whose stored bytes differ from the composed ones", () => {
      stubStore({ state: "present", stored: republished() })
      const { status, stderr } = runPromote()
      expect(status).not.toBe(0)
      expect(stderr).toContain("differs from the version the services rolled on")
      expect(existsSync(join(dir, "put-args"))).toBe(false)
      expect(existsSync(join(dir, "copy-args"))).toBe(false)
    })

    it("refuses a version key another commit owns, before any write", () => {
      stubStore({ state: "present", owner: "b".repeat(40) })
      const { status, stderr } = runPublishVersion()
      expect(status).not.toBe(0)
      expect(stderr).toContain("already belongs to gitSha bbbbbbbb")
      expect(stderr).toContain("recompose")
      expect(existsSync(join(dir, "put-args"))).toBe(false)
    })

    it("refuses when the object moved between the read and the write, and asks for a re-run", () => {
      stubStore({ state: "present", stored: republished(), put: "conflict" })
      const { status, stderr } = runPublishVersion()
      expect(status).not.toBe(0)
      expect(stderr).toContain("changed since it was read")
    })

    it("keeps every other store error fatal, as itself", () => {
      stubStore({ state: "present", stored: republished(), put: "denied" })
      const { status, stderr } = runPublishVersion()
      expect(status).not.toBe(0)
      expect(stderr).toContain("AccessDenied")
      expect(stderr).not.toContain("changed since it was read")
    })

    it("promotes by copying the stored version onto current.json under its ETag, invalidating only that path", () => {
      stubStore({ state: "present" })
      const { status, stderr, stdout } = runPromote({ EXPECTED_CURRENT_ETAG: '"current-etag"' })
      expect(status, stderr).toBe(0)
      expect(existsSync(join(dir, "put-args"))).toBe(false)
      const copy = recorded("copy-args")
      expect(copy).toContain(`--key\n${CURRENT_KEY}`)
      expect(copy).toContain(`--copy-source\ntest-bucket/${VERSION_KEY}`)
      expect(copy).toContain('--copy-source-if-match\n"etag-1"')
      expect(copy).toContain('--if-match\n"current-etag"')
      expect(copy).toContain("--cache-control\npublic, max-age=60, must-revalidate")
      expect(recorded("invalidations")).toContain(`--paths\n/${CURRENT_KEY}`)
      expect(recorded("invalidations")).not.toContain(`/${VERSION_KEY}`)
      expect(stdout).toContain("promoted: current → 0.1.0")
    })

    it.each([
      [TARGET, "v5"],
      ["playground/migr-a", "v6"],
    ])("publishes and promotes a first profile for %s", (target, generation) => {
      stubStore({ state: "absent" })
      if (target.startsWith("playground/")) {
        const profile = fullProfile()
        profile.profileId = `plyg-migr-a-${generation}`
        Reflect.deleteProperty(profile.versions["0.1.0"], "zkmoneyApiUrl")
        writeFileSync(join(outDir, `plyg-migr-a-${generation}.json`), JSON.stringify(profile))
      }
      const published = runPublishVersion({ MANIFEST_AZTEC_VERSION: generation }, target)
      expect(published.status, published.stderr).toBe(0)
      const { status, stderr } = runPromote(
        { EXPECTED_CURRENT_ETAG: "ABSENT", MANIFEST_AZTEC_VERSION: generation },
        target,
      )
      expect(status, stderr).toBe(0)
      expect(recorded("put-args")).toContain("--if-none-match\n*")
      expect(recorded("copy-args")).toContain(
        `--copy-source\ntest-bucket/${VERSION_KEY.replace("/v5/", `/${generation}/`)}`,
      )
      expect(recorded("copy-args")).toContain("--if-none-match\n*")
    })
  })
})

describe("contracts publish: portal pin", () => {
  it("compares the pinned portal case-insensitively and records the envelope's spelling", () => {
    write(envelope())
    const { status, stderr } = runPublish({ OXIDE_PORTAL: PORTAL.toLowerCase() })
    expect(status, stderr).toBe(0)
    expect(composed().versions["0.1.0"].oxide.portal).toBe(PORTAL)
  })

  it("aborts when the envelope carries no portal", () => {
    const { oxide, ...rest } = envelope()
    write({ ...rest, oxide: { manifestUrl: MANIFEST_URL, timestamp: TIMESTAMP } })
    const { status, stderr } = runPublish()
    expect(status).toBe(1)
    expect(stderr).toContain("malformed contracts envelope")
  })

  it("refuses to run without OXIDE_PORTAL", () => {
    write(envelope())
    const { status, stderr } = runPublish({ OXIDE_PORTAL: undefined })
    expect(status).toBe(1)
    expect(stderr).toContain("OXIDE_PORTAL")
  })
})
