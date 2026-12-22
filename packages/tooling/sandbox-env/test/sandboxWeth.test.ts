import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { keccak256, type Address, type Hex } from "viem"
import {
  deploymentHoldings,
  deploymentSpotHoldings,
  pinnedOxideDeployment,
} from "@obsidion/core/oxide"
import {
  WETH_ROW,
  deploymentWeth,
  isDeploymentWeth,
  wethMultiStepFeature,
} from "../scripts/lib/sandboxWeth.js"
import { MULTI_STEP_KEY } from "../scripts/lib/holdingFeatures.js"
import {
  sandboxDeployment,
  sandboxManifest,
  type OxideSandboxOutputs,
} from "../scripts/sandboxManifest.js"
import {
  SANDBOX_INVEST_PATH,
  type SandboxInvestAsset,
} from "../../../backend/config-service/src/generateSandboxProfile.js"

const A = (n: string) => ("0x" + n.repeat(20)) as Address
const L1 = (n: string) => "0x" + n.repeat(40)
const L2 = (n: string) => "0x" + n.repeat(64)
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as Address
const WETH_CODE: Hex = "0x6001"

const bridge = (key: string, n: string, token: string = A(`${n}d`)) => ({
  key,
  token,
  portal: A(`${n}1`),
  l2Token: L2(n),
  depositSubsidy: A(`${n}2`),
  withdrawalSubsidy: A(`${n}3`),
  proverSubsidy: A(`${n}4`),
  plainWithdrawalExecutor: A(`${n}5`),
})
/** A deployment as the sandbox deploys it on the roots: Sky's sUSDS bridge, the WETH bridge and DAI's. */
const outputs: OxideSandboxOutputs = {
  bridgeKey: "dai",
  token: L1("2"),
  registry: L1("3"),
  accountMetadataRegistry: L1("f"),
  accountFactory: L1("4"),
  paymaster: L1("5"),
  depositSIPAFactory: L1("6"),
  registrationSIPAFactory: L1("6"),
  addPasskeySIPAFactory: L1("6"),
  sipaResolver: L1("e"),
  resolverProofVerifier: L1("8"),
  portal: L1("1"),
  forwardingTable: L1("b"),
  feeToken: L1("2"),
  depositSubsidy: L1("9"),
  withdrawalSubsidy: L1("b"),
  proverSubsidy: L1("a"),
  plainWithdrawalExecutor: L1("7"),
  operationExecutor: L1("1"),
  l2Token: L2("1"),
  l2Broadcaster: L2("b"),
  rollupVersion: "7",
  bridges: [bridge("susds", "5"), bridge(WETH_ROW, "8", WETH)],
  features: {
    sky: {
      project: "sky",
      bridges: { sUsds: "susds", dai: "dai" },
      contracts: { skyWithdrawalExecutor: A("5e"), skyEscrowFactory: A("61") },
    },
    [MULTI_STEP_KEY]: wethMultiStepFeature({
      multiStepExecutor: A("70"),
      wethAdapter: A("71"),
      weth: WETH,
      wethCode: WETH_CODE,
    }),
  },
}
const meta = {
  deployedAtBlock: "7",
  enclaveUrl: "http://localhost:5071/rpc",
  pcr0: "0x" + "c".repeat(96),
  chainId: "31337",
  entryPoint: L1("9"),
  ensDomain: "sandbox.oxide",
  ensNode: "",
  resolverGatewayUrl: "http://localhost:5070/{sender}/{data}.json",
  resolverOperator: L1("a"),
  accountServiceUrl: "http://localhost:5060",
  fpcBeneficiary: L2("d"),
  fpcBeneficiarySalt: L2("e"),
  feeJar: L1("f"),
}
const { deployment } = pinnedOxideDeployment(sandboxManifest([sandboxDeployment(outputs, meta)]), {
  portal: L1("1"),
})

describe("a deployment with the WETH bridge", () => {
  it("names the executor and its WethAdapter as mainnet's multistep feature does", () => {
    expect(deployment.features?.find(({ project }) => project === "multistep")).toEqual({
      id: "fea-multistep-sandbox",
      project: "multistep",
      bridges: {},
      contracts: { multiStepExecutor: A("70"), wethAdapter: A("71") },
      variables: { wethAddress: WETH.toLowerCase(), wethCodeHash: keccak256(WETH_CODE) },
    })
  })

  it("reads as a spot holding on the WETH bridge, and leaves Sky's savings on their escrow", () => {
    const portal = A("81")
    const price = { kind: "defillama", coin: `ethereum:${WETH}` }
    const spots = deploymentSpotHoldings(deployment, [{ id: "eth", portal, price }])
    expect(spots.rejected).toEqual([])
    expect(spots.holdings).toMatchObject([
      { id: "eth", l2Token: L2("8"), held: { id: "brg-weth-sandbox", underlying: WETH } },
    ])
    const savings = deploymentHoldings(deployment)
    expect(savings.rejected).toEqual([])
    expect(savings.holdings).toMatchObject([{ id: "fea-sky-sandbox", rail: "skyEscrow" }])
    expect(savings.holdings[0]).not.toHaveProperty("executorView")
  })

  it("tells its WETH, which a funding path wraps, from the tokens it mints", () => {
    expect(deploymentWeth(deployment)).toBe(WETH.toLowerCase())
    expect(isDeploymentWeth(deployment, WETH)).toBe(true)
    expect(isDeploymentWeth(deployment, L1("2"))).toBe(false)
    expect(deploymentWeth({ features: deployment.features?.slice(0, 1) })).toBeUndefined()
  })

  it("deploys the bridge of every investing asset the sandbox profile lists", () => {
    const invest = JSON.parse(readFileSync(SANDBOX_INVEST_PATH, "utf8")) as Record<
      string,
      SandboxInvestAsset
    >
    const ids = new Set(deployment.bridges.map(({ id }) => id))
    const missing = Object.values(invest).filter(({ bridge }) => !ids.has(`brg-${bridge}-sandbox`))
    expect(missing).toEqual([])
  })
})
