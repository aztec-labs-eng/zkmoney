import { readFileSync } from "node:fs"
import { afterEach, expect, it, vi } from "vitest"
import type { DeploymentSpec } from "@aztec-labs/aztec/deploy"
import { BlockNumber, EpochNumber, SlotNumber } from "@aztec-labs/foundation/branded-types"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { BlockHash } from "@aztec-labs/stdlib/block"
import { MinedTxReceipt, TxExecutionResult, TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import { fundingNodeBinding, type ActiveTarget } from "../src/playgroundFunding/targets.js"
import { playgroundChain } from "../src/playgroundFunding/chain.js"

const mocks = vi.hoisted(() => ({
  createNode: vi.fn(),
  createPublicClient: vi.fn(),
  runDeployment: vi.fn(),
  fees: vi.fn(),
}))
vi.mock("@aztec-labs/aztec.js/node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aztec-labs/aztec.js/node")>()),
  createAztecNodeClient: mocks.createNode,
}))
vi.mock("@obsidion/sdk", () => ({ getHardcodedArtifact: vi.fn() }))
vi.mock("@aztec-labs/aztec/deploy", () => ({ runDeployment: mocks.runDeployment }))
vi.mock("../src/fpc/bootstrapPasswordFpc.js", () => ({ passwordFpcFeePolicy: mocks.fees }))
vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  createPublicClient: mocks.createPublicClient,
}))

const hex = (n: number, bytes = 32): `0x${string}` => `0x${n.toString(16).padStart(bytes * 2, "0")}`
const field = (value: string) => ({ toString: () => value, isZero: () => false })
const { l1 } = JSON.parse(
  readFileSync(
    new URL("../../../../targets/playground-sources/global-dev.json", import.meta.url),
    "utf8",
  ),
)
const rollup = hex(1, 20)
const target: ActiveTarget = {
  identity: "fixture",
  scope: "plyg-test",
  rollup: "123",
  portal: hex(2, 20),
  recipient: hex(3),
  salt: hex(4),
  classId: hex(5),
  admin: hex(6),
  passwordFpc: hex(7),
  passwordFpcClass: hex(8),
  nodeUrl: "https://node.example/",
}
const secrets = {
  node: fundingNodeBinding(
    { [target.scope]: { url: target.nodeUrl, apiKey: "fixture-key" } },
    target.scope,
  ),
  l1RpcUrl: "https://sepolia.example/",
  signing: () => ({ admin: hex(11), password: "fixture" }),
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function endpoints(
  rule: {
    chain?: number
    genesis?: string
    portalRollup?: string
    faucet?: string
    salt?: string
    classId?: string
  } = {},
) {
  mocks.createPublicClient.mockReturnValue({
    getChainId: async () => rule.chain ?? 11155111,
    getBlock: async () => ({ hash: rule.genesis ?? l1.genesisHash }),
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "ROLLUP" ? rule.portalRollup ?? rollup : rollup,
  })
  mocks.createNode.mockReturnValue({
    getNodeInfo: async () => ({
      l1ChainId: 11155111,
      rollupVersion: 123,
      l1ContractAddresses: {
        registryAddress: field(l1.registryAddress),
        rollupAddress: field(rollup),
        feeAssetHandlerAddress: rule.faucet && field(rule.faucet),
      },
    }),
    getContract: async (address: AztecAddress) => ({
      address,
      salt: field(rule.salt ?? target.salt),
      currentContractClassId: field(
        rule.classId ??
          (address.toString() === target.passwordFpc ? target.passwordFpcClass : target.classId),
      ),
    }),
    getProtocolContractAddresses: async () => ({ feeJuice: AztecAddress.ZERO }),
    getPublicStorageAt: async () => ({ toBigInt: () => 9n }),
  })
}

it.each([
  { mismatch: "L1 chain", chain: 1, error: /assigned Sepolia rollup/ },
  { mismatch: "L1 genesis", genesis: hex(10), error: /assigned Sepolia rollup/ },
  { mismatch: "Portal rollup", portalRollup: hex(10, 20), error: /assigned Sepolia rollup/ },
  { mismatch: "funding faucet", faucet: hex(10, 20), error: /does not use the fee-asset faucet/ },
  { mismatch: "ClaimFPC salt", salt: hex(10), error: /DAI manifest salt/ },
  { mismatch: "ClaimFPC class", classId: hex(10), error: /wallet class/ },
])("blocks funding against a mismatched $mismatch", async (rule) => {
  endpoints(rule)
  await expect(playgroundChain(target, secrets, "unused")).rejects.toThrow(rule.error)
})

it("runs only the capped ClaimFPC step against the verified Sepolia wallet", async () => {
  endpoints()
  const checked = await playgroundChain(target, secrets, "isolated-state")
  expect(await checked.balance()).toBe(9n)
  mocks.runDeployment.mockImplementation(async (spec: DeploymentSpec) => {
    expect(spec.stateDir).toBe("isolated-state")
    expect(Object.keys(spec.steps)).toEqual(["fund:claimFpc"])
    const step = spec.steps["fund:claimFpc"]!
    expect(step).toMatchObject({
      kind: "fund",
      amount: 10_000n * 10n ** 18n,
      threshold: 100n * 10n ** 18n,
    })
    if (step.kind !== "fund") throw new Error("Expected a funding step")
    expect(step).not.toHaveProperty("l1FunderKey")
    expect(step).not.toHaveProperty("l1RpcUrl")
    const resolver = {
      account: () => AztecAddress.fromStringUnsafe(target.admin),
      contract: () => {
        throw new Error("Must not depend on a deployment")
      },
    }
    expect(step.recipient(resolver).toString()).toBe(target.recipient)
    expect(step.from(resolver).toString()).toBe(target.admin)
  })
  await checked.run({})
})

it.each(["checkpoint", "timeout", "revert"] as const)(
  "waits on the protected node for a proposed claim to %s",
  async (outcome) => {
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] })
    endpoints()
    const node = mocks.createNode.getMockImplementation()!()
    const hash = TxHash.fromString(hex(42))
    let checkpointed = false
    node.getTxReceipt = async (queried: TxHash) => {
      expect(queried.toString()).toBe(hash.toString())
      return new MinedTxReceipt(
        hash,
        checkpointed ? TxStatus.CHECKPOINTED : TxStatus.PROPOSED,
        checkpointed && outcome === "revert"
          ? TxExecutionResult.REVERTED
          : TxExecutionResult.SUCCESS,
        1n,
        BlockHash.ZERO,
        BlockNumber(1),
        SlotNumber(1),
        0,
        EpochNumber(1),
        undefined,
      )
    }
    const chain = await playgroundChain(target, secrets, "unused")
    let result: string | undefined
    const settled = chain.waitForCheckpoint(hash.toString()).then(
      () => {
        result = "success"
      },
      (error: Error) => {
        result = error.message
      },
    )
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toBeUndefined()
    checkpointed = outcome !== "timeout"
    await vi.advanceTimersByTimeAsync(outcome === "timeout" ? 121_000 : 1_000)
    await settled
    expect(result).toBe(
      {
        checkpoint: "success",
        timeout: "ClaimFPC claim did not reach a checkpoint",
        revert: "ClaimFPC claim did not succeed",
      }[outcome],
    )
  },
)

it("checks the protected binding before creating any authenticated node client", async () => {
  mocks.createNode.mockClear()
  await expect(
    playgroundChain({ ...target, nodeUrl: "https://other.example/" }, secrets, "unused"),
  ).rejects.toThrow(/does not match/)
  expect(mocks.createNode).not.toHaveBeenCalled()
})

it.each([
  "http://node.example/",
  "https://secret@node.example/",
  "https://node.example/?key=secret",
])("rejects an unsafe binding without printing its URL", (url) => {
  expect(() => fundingNodeBinding({ [target.scope]: { url } }, target.scope)).toThrow(
    /^Expected a credential-free HTTPS playground node URL$/,
  )
})

it("pins node requests to the protected binding without redirects or secret-bearing failures", async () => {
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    expect(init?.redirect).toBe("error")
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(new Headers(init?.headers).get("x-api-key")).toBe(secrets.node.apiKey)
    return Response.json({ error: { message: secrets.node.apiKey } })
  })
  vi.stubGlobal("fetch", request)
  endpoints()
  await playgroundChain(target, secrets, "unused")
  const [url, { fetch }] = mocks.createNode.mock.lastCall!
  await expect(fetch("https://other.example/", {})).rejects.toThrow(/differs from/)
  expect(request).not.toHaveBeenCalled()
  await expect(fetch(url, {})).rejects.toThrow(/^protected funding node returned an RPC error$/)
  expect(request.mock.calls[0]?.[0]).toBe(secrets.node.url)
})
