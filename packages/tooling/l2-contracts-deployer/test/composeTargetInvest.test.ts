/**
 * The contracts publish writes a target's investing assets into the profile once the deployment it
 * pins carries them. Each case composes the committed prod target, with the case's keys added to
 * its resolved copy, against a manifest built from the portals it names.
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

const prod = JSON.parse(readFileSync(join(REPO_ROOT, "targets/prod.json"), "utf8"))
const [DAI_PORTAL] = prod.portals.main
const SKY = "fea-sky-v6"
const savings = (id: string) =>
  prod.portals.savings.find((entry: { id: string }) => entry.id === id)
const vault = savings(prod.holdings.find((id: string) => id !== SKY))

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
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
const SAVINGS_BRIDGES = [
  bridge("dai", DAI_PORTAL, DAI, "03"),
  bridge("susds", savings(SKY).portal, "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD", "05"),
  bridge("steakusdc", vault.portal, "0xbeef088055857739C12CD3765F20b7679Def0f51", "09"),
]
const BRIDGES = [...SAVINGS_BRIDGES, bridge("weth", WETH_PORTAL, WETH, "1e")]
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
  id: "eth",
  portal: WETH_PORTAL,
  price: { kind: "defillama", coin: `ethereum:${WETH}` },
}
const INVEST = {
  portals: { ...prod.portals, invest: [ETH] },
  invest: ["eth"],
  investCopy: {
    eth: {
      name: "Ethereum",
      symbol: "ETH",
      about: "Ethereum's own asset.",
      priceFrom: "DefiLlama",
      risk: "Its price moves.",
    },
  },
}

let dir: string

beforeEach(() => {
  dir = scratchDir("compose-target-invest-")
  // The resolved target is the committed one plus the case's keys.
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

const compose = (extra: Record<string, unknown>, bridges = BRIDGES) => {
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
          updatedAt: TIMESTAMP,
          chainId: "1",
          rollupVersion: prod.shared.rollupVersion,
          enclaveUrl: "https://enclave.example/rpc",
          feeToken: DAI,
          bridges,
          features: FEATURES,
        },
      ],
    }),
  )
  stub(
    join(dir, "bin", "curl"),
    `[ "\${@: -1}" = "${MANIFEST_URL}" ] || { echo "unexpected curl: $*" >&2; exit 1; }\ncat "${manifest}"`,
  )
  writeFileSync(join(dir, "extra.json"), JSON.stringify(extra))
  const slice = join(dir, "run", "contracts.json")
  const oxide = {
    manifestUrl: MANIFEST_URL,
    portal: DAI_PORTAL,
    timestamp: TIMESTAMP,
    gitSha: OXIDE_SHA,
  }
  writeFileSync(slice, JSON.stringify(contractsEnvelope(prod.network, oxide)))
  return runProfileScript("compose_contracts_slice.sh", "prod", dir, {
    MANIFEST_AZTEC_VERSION: "v6",
    MANIFEST_SLICE_PATH: slice,
    OXIDE_MANIFEST_URL: MANIFEST_URL,
    OXIDE_PORTAL: DAI_PORTAL,
  })
}

const composed = () => JSON.parse(readFileSync(join(dir, "profiles", "prod-v6.json"), "utf8"))

describe("contracts publish: the target's investing assets", () => {
  it("writes them as the target has them, in a version the profile validator accepts", () => {
    const { status, stderr } = compose(INVEST)
    expect(status, stderr).toBe(0)
    const profile = composed()
    const version = profile.versions[profile.current]
    expect(version.portals).toEqual(INVEST.portals)
    expect(version.invest).toEqual(INVEST.invest)
    expect(version.investCopy).toEqual(INVEST.investCopy)
    expect(version.holdings).toEqual(prod.holdings)

    profile.versions[profile.current] = {
      ...version,
      nodeUrl: "https://node.example",
      l1RpcUrl: prod.l1RpcUrl,
      accountServiceUrl: "https://account.example",
      zkmoneyApiUrl: "https://api.example",
      paylinkDomain: "https://paylink.example",
    }
    mkdirSync(join(dir, "full"))
    const file = join(dir, "full", "prod-v6.json")
    writeFileSync(file, JSON.stringify(profile))
    const validated = spawnSync(
      "pnpm",
      ["--dir", "packages/backend/config-service", "--silent", "validate", file],
      { cwd: REPO_ROOT, encoding: "utf8" },
    )
    expect(validated.status, validated.stdout + validated.stderr).toBe(0)
  })

  it.each([
    [
      "an invest portal the pinned deployment lacks",
      INVEST,
      SAVINGS_BRIDGES,
      `invest portal eth ${WETH_PORTAL} is no bridge of v6`,
    ],
    [
      "an asset priced by a kind the wallet does not read",
      {
        ...INVEST,
        portals: { ...INVEST.portals, invest: [{ ...ETH, price: { kind: "oracle" } }] },
      },
      BRIDGES,
      "investing asset eth is refused: holding.unsupported price oracle",
    ],
    [
      "a listed asset with no words",
      { ...INVEST, investCopy: undefined },
      BRIDGES,
      "investing asset eth has no words in investCopy",
    ],
  ])("refuses %s", (_name, extra, bridges, problem) => {
    const { status, stderr } = compose(extra, bridges)
    expect(status).toBe(1)
    expect(stderr).toContain(problem)
  })
})
