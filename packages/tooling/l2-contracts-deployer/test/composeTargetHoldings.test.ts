/**
 * The contracts publish writes a target's portals, holdings and investing assets into the profile
 * once the deployment it pins carries them. Each case composes a committed target, with the case's
 * keys added to its resolved copy, against a manifest built from the portals it names.
 */
import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  contractsEnvelope,
  REPO_ROOT,
  runProfileScript,
  scratchDir,
  stub,
} from "./composeHarness.js"

const OXIDE_SHA = "d".repeat(40)
const TIMESTAMP = "2026-08-19T12:00:00Z"
const MANIFEST_URL = "https://oxide.example/v6/v6-prod/releases.json"

const target = (name: string) =>
  JSON.parse(readFileSync(join(REPO_ROOT, `targets/${name}.json`), "utf8"))
const prod = target("prod")
const [DAI_PORTAL] = prod.portals.main
const SKY = "fea-sky-v6"
const savings = (id: string) =>
  prod.portals.savings.find((entry: { id: string }) => entry.id === id)
const vault = savings(prod.holdings.find((id: string) => id !== SKY))

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"
const address = (byte: string) => "0x" + byte.repeat(20)
const bridge = (key: string, portal: string, token: string, byte: string) => ({
  key,
  bridgeId: `brg-${key}-v6`,
  token,
  underlying: token,
  portal,
  l2Token: "0x" + byte.repeat(32),
})
const WETH_PORTAL = address("1e")
const WBTC_PORTAL = address("1b")
const BRIDGES = [
  bridge("dai", DAI_PORTAL, DAI, "03"),
  bridge("susds", savings(SKY).portal, "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD", "05"),
  bridge("steakusdc", vault.portal, "0xbeef088055857739C12CD3765F20b7679Def0f51", "09"),
]
const INVEST_BRIDGES = [
  ...BRIDGES,
  bridge("weth", WETH_PORTAL, WETH, "1e"),
  bridge("wbtc", WBTC_PORTAL, WBTC, "1b"),
]
const FEATURES = {
  [SKY]: {
    project: "sky",
    bridges: { dai: "brg-dai-v6", sUsds: "brg-susds-v6" },
    contracts: { skyEscrowFactory: address("fa"), skyWithdrawalExecutor: address("e5") },
  },
  "fea-multistep-v6": {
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
  },
}

const ETH = {
  id: "weth",
  portal: WETH_PORTAL,
  base: DAI_PORTAL,
  conversion: "UniswapV3",
  price: { kind: "chainlink", feed: "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419" },
  path: [{ fee: 500, token: WETH }],
}
const BTC = {
  id: "wbtc",
  portal: WBTC_PORTAL,
  base: DAI_PORTAL,
  conversion: "UniswapV3",
  price: { kind: "chainlink", feed: "0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c" },
  path: [
    { fee: 500, token: WETH },
    { fee: 500, token: WBTC },
  ],
}
const words = (name: string, symbol: string) => ({
  name,
  symbol,
  about: `${name}, held privately.`,
  priceFrom: "Chainlink",
  risk: "Its price moves.",
  terms: [{ label: "Investing risks", url: "https://zk.money/investing-risks" }],
})
const INVEST = {
  portals: { ...prod.portals, invest: [ETH, BTC] },
  invest: ["weth", "wbtc"],
  investCopy: { weth: words("Ether", "ETH"), wbtc: words("Bitcoin", "BTC") },
}

let dir: string

beforeEach(() => {
  dir = scratchDir("compose-target-holdings-")
  stub(
    join(dir, "bin", "node"),
    `"${process.execPath}" "$@" || exit
case "$1" in
  *write_resolved_target.ts)
    jq -s '.[0] + .[1]' "$3" "${join(dir, "extra.json")}" > "$3.extra" && mv "$3.extra" "$3" ;;
esac`,
  )
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

const serve = ({
  bridges = BRIDGES,
  features = FEATURES as Record<string, unknown>,
  updatedAt = TIMESTAMP,
} = {}) => {
  const manifest = join(dir, "manifest.json")
  writeFileSync(
    manifest,
    JSON.stringify({
      schemaVersion: "5",
      deployments: [
        {
          label: "v6",
          gitSha: OXIDE_SHA,
          deployedAt: TIMESTAMP,
          updatedAt,
          chainId: "1",
          rollupVersion: prod.shared.rollupVersion,
          enclaveUrl: "https://enclave.example/rpc",
          feeToken: DAI,
          bridges,
          features,
        },
      ],
    }),
  )
  stub(
    join(dir, "bin", "curl"),
    `[ "\${@: -1}" = "${MANIFEST_URL}" ] || { echo "unexpected curl: $*" >&2; exit 1; }
cat "${manifest}"`,
  )
}

/** Composes `name`'s profile with `keys` added to its target. */
const compose = (keys: Record<string, unknown> = {}, name = "prod") => {
  writeFileSync(join(dir, "extra.json"), JSON.stringify(keys))
  const slicePath = join(dir, "run", "contracts.json")
  const oxide = {
    manifestUrl: MANIFEST_URL,
    portal: DAI_PORTAL,
    timestamp: TIMESTAMP,
    gitSha: OXIDE_SHA,
  }
  writeFileSync(slicePath, JSON.stringify(contractsEnvelope(target(name).network, oxide)))
  return runProfileScript("compose_contracts_slice.sh", name, dir, {
    MANIFEST_AZTEC_VERSION: "v6",
    MANIFEST_SLICE_PATH: slicePath,
    OXIDE_MANIFEST_URL: MANIFEST_URL,
    OXIDE_PORTAL: DAI_PORTAL,
  })
}

describe("contracts publish: the target's portals, holdings and investing assets", () => {
  it.each([
    ["without", {}, BRIDGES, { ...prod, invest: undefined, investCopy: undefined }],
    ["with", INVEST, INVEST_BRIDGES, { ...prod, ...INVEST }],
  ])(
    "writes them as the target has them, %s investing assets, in a version the validator accepts",
    (_, keys, bridges, expected) => {
      serve({ bridges })
      const { status, stderr } = compose(keys)
      expect(status, stderr).toBe(0)
      const file = join(dir, "profiles", "prod-v6.json")
      const profile = JSON.parse(readFileSync(file, "utf8"))
      const version = profile.versions[profile.current]
      for (const key of ["portals", "holdings", "holdingCopy", "invest", "investCopy"] as const) {
        expect(version[key], key).toEqual(expected[key])
      }

      profile.versions[profile.current] = {
        ...version,
        nodeUrl: "https://node.example",
        l1RpcUrl: prod.l1RpcUrl,
        accountServiceUrl: "https://account.example",
        zkmoneyApiUrl: "https://api.example",
        paylinkDomain: "https://paylink.example",
      }
      mkdirSync(join(dir, "full"))
      const full = join(dir, "full", "prod-v6.json")
      writeFileSync(full, JSON.stringify(profile))
      const validated = spawnSync(
        "pnpm",
        ["--dir", "packages/backend/config-service", "--silent", "validate", full],
        { cwd: REPO_ROOT, encoding: "utf8" },
      )
      expect(validated.status, validated.stdout + validated.stderr).toBe(0)
    },
  )

  it("drops a key the target no longer has when it composes the same commit again", () => {
    serve({ bridges: INVEST_BRIDGES })
    expect(compose(INVEST).status).toBe(0)
    const { status, stderr } = compose()
    expect(status, stderr).toBe(0)
    const profile = JSON.parse(readFileSync(join(dir, "profiles", "prod-v6.json"), "utf8"))
    const version = profile.versions[profile.current]
    expect(version.portals).toEqual(prod.portals)
    expect(version).not.toHaveProperty("invest")
    expect(version).not.toHaveProperty("investCopy")
  })

  it.each([
    [
      "a savings portal the pinned deployment lacks",
      {},
      { bridges: BRIDGES.filter(({ key }) => key !== "steakusdc") },
      `savings portal ${vault.id}'s portal ${vault.portal} is no bridge of v6`,
    ],
    [
      "a savings portal named for a manifest feature that is no holding",
      {},
      { features: { ...FEATURES, [SKY]: { ...FEATURES[SKY], project: "swap" } } },
      `holding ${SKY} is refused: holding.unsupported`,
    ],
    [
      "an invest portal the pinned deployment lacks",
      INVEST,
      { bridges: INVEST_BRIDGES.filter(({ key }) => key !== "wbtc") },
      `invest portal wbtc's portal ${WBTC_PORTAL} is no bridge of v6`,
    ],
    [
      "an investing asset the pinned deployment refuses",
      { ...INVEST, portals: { ...INVEST.portals, invest: [ETH, { ...BTC, conversion: "Curve" }] } },
      { bridges: INVEST_BRIDGES },
      "holding wbtc is refused: holding.unsupported conversion Curve",
    ],
    [
      "an asset no invest portal names",
      { ...INVEST, invest: ["weth", "wsol"] },
      { bridges: INVEST_BRIDGES },
      "invest lists wsol, which portals.invest does not name",
    ],
    [
      "a mainnet asset with no terms link",
      {
        ...INVEST,
        investCopy: { ...INVEST.investCopy, wbtc: { ...words("Bitcoin", "BTC"), terms: [] } },
      },
      { bridges: INVEST_BRIDGES },
      "asset wbtc is listed on mainnet with no terms link in investCopy",
    ],
  ])("refuses %s", (_, keys, served, problem) => {
    serve(served)
    const { status, stderr } = compose(keys)
    expect(status).toBe(1)
    expect(stderr).toContain("holdings fail their check")
    expect(stderr).toContain(problem)
  })

  it.each([
    ["its holdings", "prod", {}],
    ["investing assets alone", "staging", { invest: INVEST.invest, investCopy: INVEST.investCopy }],
  ])(
    "refuses a manifest republished since the contracts deploy read it, for %s",
    (_, name, keys) => {
      serve({ updatedAt: "2026-08-20T12:00:00Z" })
      const { status, stderr } = compose(keys, name)
      expect(status).toBe(1)
      expect(stderr).toContain("since the contracts deploy read it")
    },
  )
})
