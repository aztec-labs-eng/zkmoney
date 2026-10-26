/**
 * Sets up, runs and resets the assistant's 20 scripted DeFi interactions on the sandbox.
 *
 *   pnpm ai-call list
 *   pnpm ai-call <id|all>              setup, then the relayer run, then reset
 *   pnpm ai-call setup <id|all>        deploy what is missing, top up liquidity, airdrop to --recipient
 *   pnpm ai-call simulate <id|all>     planner proposal -> verifier -> eth_simulateV1, no burn (seconds)
 *   pnpm ai-call run <id|all>          the full path: L2 burn, relayer, CallExecutor (about a minute each)
 *   pnpm ai-call reset <id|all>        top up liquidity, and a fresh airdrop with the default claims
 *
 * `--recipient <address>` sets the L1 recipient of `simulate` and of the airdrop that `setup` deploys. The default is
 * anvil #1, which holds a claim of the default airdrop.
 */
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { FakePlanner } from "@oxide/experiments/ai_call/planner.js"
import {
  SANDBOX_INTERACTIONS,
  readSandboxLive,
  type SandboxInteraction,
} from "@oxide/experiments/ai_call/sandbox_interactions.js"
import { sandboxRegistry, sandboxRequestData } from "@oxide/experiments/ai_call/sandbox_registry.js"
import { rpcSimulation, verifyProposal } from "@oxide/experiments/ai_call/verifier.js"
import { TestERC20Abi } from "@oxide/l1-contracts"
import { withdrawalExecutionAmount } from "@oxide/oxide-lib/executor.js"
import { erc20Abi, formatUnits, getAddress, isAddress, parseEther, toHex, type Address } from "viem"
import { type AiCallDemo, deployAiCallDemo, updateAiCallDemo } from "./deploySandboxAiCall.js"
import { defiClients, deployAirdrop } from "./deploySandboxAiCallDefi.js"
import { DEFAULT_L1_RPC_URL } from "./deploySandboxOxide.js"
import { readSandboxManifest, sandboxPortal } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../../../../..")
const RELAYER_TEST = "test/sandbox/aiCall.defi.relayer.test.ts"
/** Anvil #1, which holds a claim of the default airdrop. */
const DEFAULT_RECIPIENT: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
/** The withdrawal of every scripted interaction, before fees. */
const AMOUNT = parseEther("50")
/** A stand-in fallback commitment below the BN254 field modulus, for simulations only. */
const SIMULATION_COMMITMENT = toHex(0xfa11bacn, { size: 32 })
const MIN_LIQUIDITY = parseEther("100000")
const TOP_UP = parseEther("1000000")
const USAGE =
  "usage: pnpm ai-call list | <id|all> | setup|simulate|run|reset <id|all> [--recipient <address>]"

function readDemo() {
  const manifest = readSandboxManifest(
    resolve(process.env.OXIDE_SANDBOX_MANIFEST_PATH || SANDBOX_MANIFEST_PATH),
  )
  const portal = sandboxPortal().toLowerCase()
  const entry = manifest.deployments.find((d) => d.portal.toLowerCase() === portal)
  const demo = entry?.aiCallDemo as AiCallDemo | undefined
  if (!entry || !demo?.defi || !entry.callExecutor) {
    throw new Error("the sandbox has no AI call DeFi demo; run pnpm ai-call setup all")
  }
  return {
    demo,
    defi: demo.defi,
    dai: getAddress(entry.token as string),
    executor: getAddress(entry.callExecutor as string),
  }
}

function pick(query: string | undefined): SandboxInteraction[] {
  if (query === "all") return SANDBOX_INTERACTIONS
  const found = SANDBOX_INTERACTIONS.find((i, n) => i.id === query || String(n + 1) === query)
  if (!found) throw new Error(`unknown interaction "${query}". ${USAGE}`)
  return [found]
}

/** Keeps each liquidity-holding mock above `MIN_LIQUIDITY`, so repeated runs do not run dry. */
async function topUp(l1RpcUrl: string, ids: Set<string>): Promise<void> {
  const { defi, demo } = readDemo()
  const { publicClient, write, mintAsTokenOwner } = defiClients(l1RpcUrl)
  const holders: { id: string; token: Address; holder: Address; mint: () => Promise<unknown> }[] = [
    {
      id: "psm-buy-gem",
      token: demo.usdc,
      holder: defi.litePsm,
      mint: () => mintAsTokenOwner(demo.usdc, defi.litePsm, TOP_UP),
    },
    {
      id: "balancer-swap",
      token: demo.usdc,
      holder: defi.balancer.vault,
      mint: () => mintAsTokenOwner(demo.usdc, defi.balancer.vault, TOP_UP),
    },
    {
      id: "pendle-buy-pt",
      token: defi.pendle.pt,
      holder: defi.pendle.router,
      mint: () => write(defi.pendle.pt, TestERC20Abi, "mint", [defi.pendle.router, TOP_UP]),
    },
  ]
  for (const h of holders.filter((h) => ids.has(h.id))) {
    const held = await publicClient.readContract({
      address: h.token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [h.holder],
    })
    if (held < MIN_LIQUIDITY) {
      await h.mint()
      console.log(`${h.id}: topped up ${h.holder}`)
    }
  }
}

async function freshAirdrop(l1RpcUrl: string, recipients: Address[]): Promise<void> {
  await updateAiCallDemo(async (demo) => {
    const airdrop = await deployAirdrop(l1RpcUrl, demo.defi!.airdrop.token, recipients)
    console.log(
      `merkle-claim: new distributor ${airdrop.distributor} for ${airdrop.claims.length} claims`,
    )
    return { ...demo, defi: { ...demo.defi!, airdrop } }
  })
}

async function setup(l1RpcUrl: string, chosen: SandboxInteraction[], recipient?: Address) {
  await deployAiCallDemo()
  await topUp(l1RpcUrl, new Set(chosen.map((i) => i.id)))
  if (recipient && chosen.some((i) => i.id === "merkle-claim")) {
    await freshAirdrop(l1RpcUrl, [recipient])
  }
}

async function reset(l1RpcUrl: string, chosen: SandboxInteraction[]) {
  await topUp(l1RpcUrl, new Set(chosen.map((i) => i.id)))
  if (chosen.some((i) => i.id === "merkle-claim")) await freshAirdrop(l1RpcUrl, [])
}

async function simulate(l1RpcUrl: string, chosen: SandboxInteraction[], recipient: Address) {
  const { demo, dai, executor } = readDemo()
  const { publicClient } = defiClients(l1RpcUrl)
  const live = await readSandboxLive(publicClient, dai, demo)
  const registry = sandboxRegistry(dai, demo, live)
  const executorAmount = withdrawalExecutionAmount(AMOUNT, 0n)
  const spendable = executorAmount - WITHDRAW_RELAYER_TIP
  const block = await publicClient.getBlock()
  let failures = 0
  for (const interaction of chosen) {
    const env = { spendable, daiUsdcTick: live.daiUsdcTick!, daiIsToken0: live.daiIsToken0! }
    const proposal = await new FakePlanner(() => interaction.proposal(env)).plan({
      request: interaction.request,
      registry,
      asset: { symbol: "DAI", decimals: 18 },
      spendable,
    })
    const output = registry.tokens.find((t) => t.symbol === interaction.output)!
    const verdict = await verifyProposal(rpcSimulation(publicClient), proposal, {
      registry,
      executor,
      asset: { address: dai, symbol: "DAI", decimals: 18 },
      executorAmount,
      outcome: { token: output, recipient },
      relayerTip: WITHDRAW_RELAYER_TIP,
      fallbackRelayerTip: WITHDRAW_RELAYER_TIP / 2n,
      fallbackRecipientCommitment: SIMULATION_COMMITMENT,
      postFreezeFallbackRecipient: recipient,
      deadline: block.timestamp + 7n * 86_400n,
      minGas: 400_000n,
      requestData: sandboxRequestData(demo, proposal.protocol, recipient),
    })
    const delta = verdict.simulation?.deltas[0]
    const result = verdict.approved
      ? `approved, Tier ${verdict.tier}, simulated ${formatUnits(delta ?? 0n, output.decimals)} ${
          output.symbol
        }, ` +
        `spent ${formatUnits(verdict.simulation?.spent ?? 0n, 18)} DAI, gas ${
          verdict.simulation?.gasUsed
        }`
      : `REFUSED: ${verdict.problems.join("; ")}`
    if (!verdict.approved) failures++
    console.log(`${interaction.id}: ${result}`)
    if (process.env.AI_CALL_VERBOSE) console.log(verdict.review.map((l) => `    ${l}`).join("\n"))
  }
  if (failures > 0)
    throw new Error(`${failures} of ${chosen.length} interactions failed in simulation`)
}

function run(chosen: SandboxInteraction[]): void {
  const filter =
    chosen.length === SANDBOX_INTERACTIONS.length ? [] : ["-t", chosen.map((i) => i.id).join("|")]
  const result = spawnSync(
    "pnpm",
    ["--dir", resolve(REPO_ROOT, "packages/sdk"), "test:paylink-relayer", RELAYER_TEST, ...filter],
    { stdio: "inherit" },
  )
  if (result.status !== 0) throw new Error(`the relayer run failed (exit ${result.status})`)
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const flag = args.indexOf("--recipient")
  const recipientArg = flag >= 0 ? args.splice(flag, 2)[1] : undefined
  if (recipientArg !== undefined && !isAddress(recipientArg)) throw new Error(USAGE)
  const recipient = recipientArg ? getAddress(recipientArg) : undefined
  const [first, second] = args
  const l1RpcUrl = process.env.L1_RPC_URL || DEFAULT_L1_RPC_URL

  if (first === "list") {
    SANDBOX_INTERACTIONS.forEach((i, n) =>
      console.log(
        `${String(n + 1).padStart(2)} ${i.id.padEnd(22)} ${i.source.padEnd(4)} ` +
          `${(i.extensions.join(",") || "-").padEnd(12)} -> ${i.output.padEnd(15)} ${i.title}`,
      ),
    )
  } else if (first === "setup") {
    await setup(l1RpcUrl, pick(second), recipient)
  } else if (first === "simulate") {
    await simulate(l1RpcUrl, pick(second), recipient ?? DEFAULT_RECIPIENT)
  } else if (first === "run") {
    run(pick(second))
  } else if (first === "reset") {
    await reset(l1RpcUrl, pick(second))
  } else if (first && !second) {
    const chosen = pick(first)
    await setup(l1RpcUrl, chosen, recipient)
    try {
      run(chosen)
    } finally {
      await reset(l1RpcUrl, chosen)
    }
  } else {
    throw new Error(USAGE)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
