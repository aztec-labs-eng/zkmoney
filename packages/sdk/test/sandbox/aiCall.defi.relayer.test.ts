/**
 * The assistant's 20 scripted DeFi interactions, each through the planner interface, the verifier, an L2 burn into the
 * `CallExecutor`, and the running relayer. Requires `pnpm sandbox:up`, which deploys the DeFi contracts. One funded
 * L2 account runs the cases in order.
 * Run: pnpm --dir packages/tooling/sandbox-env ai-call run all, or ai-call run <id> for one case.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createWalletClient, erc20Abi, http, parseEther, type Address } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { airdropTree } from "@oxide/experiments/ai_call/merkle_tree.js"
import { FakePlanner } from "@oxide/experiments/ai_call/planner.js"
import { SANDBOX_INTERACTIONS } from "@oxide/experiments/ai_call/sandbox_interactions.js"
import {
  sandboxRegistry,
  sandboxRequestData,
  type AiCallSandboxDemo,
} from "@oxide/experiments/ai_call/sandbox_registry.js"
import { TestERC20Abi } from "@oxide/l1-contracts"
import {
  MerkleDistributorAbi,
  MerkleDistributorBytecode,
} from "@oxide/l1-contracts/abis/MerkleDistributor.js"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { withdrawalExecutionAmount } from "@oxide/oxide-lib/executor.js"
import { AMOUNT, L1_RPC_URL, ONE, fundedHarness, readOutput } from "./aiCallHarness.js"

/** Anvil account #7, which owns the airdrop token (deploySandboxAiCallDefi.ts). */
const DEFI_OWNER_KEY = "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356"
const AIRDROP_AMOUNT = parseEther("1000")

describe("the assistant's DeFi interactions through the running relayer", () => {
  let harness: Awaited<ReturnType<typeof fundedHarness>>

  beforeAll(async () => {
    harness = await fundedHarness(BigInt(SANDBOX_INTERACTIONS.length) * AMOUNT + 100n * ONE)
  }, 900_000)

  afterAll(async () => {
    await harness?.stop()
  })

  /** A new airdrop of the curated token with one claim for `recipient`, as `ai-call setup merkle-claim` makes. */
  async function airdropFor(demo: AiCallSandboxDemo, recipient: Address) {
    const owner = createWalletClient({
      account: privateKeyToAccount(DEFI_OWNER_KEY),
      chain: foundry,
      transport: http(L1_RPC_URL),
    })
    const token = demo.defi!.airdrop.token
    const claims = [{ account: recipient, amount: AIRDROP_AMOUNT }]
    const deployed = await harness.client.waitForTransactionReceipt({
      hash: await owner.deployContract({
        abi: MerkleDistributorAbi,
        bytecode: MerkleDistributorBytecode,
        args: [token, airdropTree(claims).root],
      }),
    })
    const distributor = deployed.contractAddress!
    await harness.client.waitForTransactionReceipt({
      hash: await owner.writeContract({
        address: token,
        abi: TestERC20Abi,
        functionName: "mint",
        args: [distributor, AIRDROP_AMOUNT],
      }),
    })
    const airdrop = {
      distributor,
      token,
      claims: [{ account: recipient, amount: AIRDROP_AMOUNT.toString() }],
    }
    return { ...demo, defi: { ...demo.defi!, airdrop } }
  }

  for (const interaction of SANDBOX_INTERACTIONS) {
    it(`${interaction.id}: ${interaction.title}`, async () => {
      const { client, dai, executor, sandboxLive, callThroughRelayer } = harness
      const recipient = privateKeyToAccount(generatePrivateKey()).address
      const demo =
        interaction.id === "merkle-claim" ? await airdropFor(harness.demo, recipient) : harness.demo
      const live = await sandboxLive()
      const registry = sandboxRegistry(dai, demo, live)
      const spendable = withdrawalExecutionAmount(AMOUNT, 0n) - WITHDRAW_RELAYER_TIP
      const env = { spendable, daiUsdcTick: live.daiUsdcTick!, daiIsToken0: live.daiIsToken0! }
      const proposal = await new FakePlanner(() => interaction.proposal(env)).plan({
        request: interaction.request,
        registry,
        asset: { symbol: "DAI", decimals: 18 },
        spendable,
      })
      const output = registry.tokens.find((t) => t.symbol === interaction.output)!

      const result = await callThroughRelayer(proposal, {
        output,
        recipient,
        registry,
        requestData: sandboxRequestData(demo, proposal.protocol, recipient),
      })

      expect(result.outcome.eventName).toBe("CallSettled")
      const check = result.payload.outputChecks[0]!
      expect(await readOutput(client, check)).toBeGreaterThanOrEqual(check.minDelta)
      expect(check.minDelta).toBeGreaterThan(0n)
      const daiInExecutor = await client.readContract({
        address: dai,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [executor],
      })
      expect(daiInExecutor).toBe(0n)
      if (check.query === "0x" && check.token !== "0x0000000000000000000000000000000000000000") {
        expect(await readOutput(client, { ...check, account: executor })).toBe(0n)
      }
      console.log(
        `${interaction.id}: CallSettled in ${result.outcome.transactionHash}, ` +
          `min ${check.minDelta}, simulated ${result.verdict.simulation?.deltas[0]}`,
      )
    }, 900_000)
  }
})
