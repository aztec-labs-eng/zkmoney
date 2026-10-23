/**
 * Fund the FPCs of one network + registry slot without walking the deploy graph.
 *
 * A deploy bridges a float into each FPC it owns, but nobody runs a deploy in order to refill an
 * FPC, and the deploy never refills the PasswordFPC at all. This run does only the funding: the
 * PasswordFPC through its own self-paid `refuel` (the one thing that works at a balance of zero),
 * everything else through the deploy framework's fund steps, paid for through the PasswordFPC the
 * way the deploy pays. Idempotent on each FPC's public balance and resumable from the same state
 * files the deploy uses, so an interrupted bridge claim resumes on the next run of either.
 *
 * Every recipient must already be live on chain: bridging to a counterfactual nobody will deploy
 * strands the juice, so the run derives the slot's addresses and refuses any that hold no contract.
 */
import { runDeployment } from "@aztec/aztec/deploy"
import type { DeploymentSpec, FeePolicy, StepSpec, Steps } from "@aztec/aztec/deploy"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import { AZTEC_NODE_API_KEY, Network, SANDBOX_FPC_PASSWORD } from "@obsidion/core/constants"
import { DEFAULT_CONTRACTS, createNode, getHardcodedArtifact } from "@obsidion/sdk"
import { assertFpcPassword } from "@obsidion/service-runtime/secrets/assertFpcPassword"
import { requireClaimFpcPin } from "./claimFpcPin.js"
import { FPC_MAX_FEE, resolveChainEnv, slotSalt, type ChainEnvOptions } from "./deployEnv.js"
import { resolveDeployStateDir } from "./deployStateDir.js"
import { passwordFpcBridgeDeps } from "./fpc/bootstrapPasswordFpcForDeploy.js"
import { derivePasswordFpcInstance, passwordFpcFeePolicy } from "./fpc/bootstrapPasswordFpc.js"
import { refuelPasswordFpc } from "./fpc/refuelPasswordFpc.js"
import { planFundRun, type FundPlan, type FundTarget, type SlotFpcs } from "./fundPlan.js"
import { loadOxideTupleForDeploy } from "./oxideEnv.js"
import dotenv from "dotenv"
dotenv.config()

export interface FundOptions extends ChainEnvOptions {
  /** Registry slot whose FPCs are funded. */
  version: string
  /** FPC addresses to fund instead of the slot's own. */
  recipients?: string[]
  /** Bridged amount (wei) for every target; default per FPC. */
  amount?: bigint
  /** Balance (wei) under which a target is topped up; default per FPC. */
  threshold?: bigint
}

export async function fundFpcs(options: FundOptions): Promise<FundPlan> {
  const { network, version } = options
  const env = resolveChainEnv(options)
  const isSandbox = network === Network.SANDBOX
  // Mirrors the deploy: sandbox pays through its free canonical SponsoredFPC unless told otherwise.
  const usePasswordFpc = !isSandbox || process.env.PASSWORD_FPC_ON_SANDBOX === "true"
  const stateDir = resolveDeployStateDir(network)

  console.log(`\n⛽ Funding FPCs on ${network} (slot ${version}, node ${env.nodeUrl})`)

  const sponsorFpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.sponsorFPC)
  const passwordFpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.passwordFPC)
  const salt = slotSalt(version)

  const deps = await passwordFpcBridgeDeps({
    nodeUrl: env.nodeUrl,
    nodeApiKey: AZTEC_NODE_API_KEY,
    adminSecretKey: env.adminSecretKey,
    l1FunderKey: env.l1FunderKey,
    l1RpcUrl: env.l1RpcUrl,
    l1ChainId: env.l1ChainId,
    stateDir,
    local: isSandbox,
  })
  const admin = deps.admin.getAddress()

  // The slot's addresses, derived the way the deploy derives them. SponsorFPC is an ordinary
  // admin-deployed contract at the slot salt; ClaimFPC sits where oxide's manifest pins it.
  const sponsorFpc = await getContractInstanceFromInstantiationParams(sponsorFpcArtifact, {
    salt,
    deployer: admin,
  })
  const passwordFpcParams = usePasswordFpc
    ? {
        salt,
        password: isSandbox ? SANDBOX_FPC_PASSWORD : assertFpcPassword(),
        maxFee: FPC_MAX_FEE,
        artifact: passwordFpcArtifact,
      }
    : undefined
  const slot: SlotFpcs = {
    sponsorFpc: sponsorFpc.address.toString(),
    claimFpc: await resolveClaimFpcPin(network),
    passwordFpc: passwordFpcParams
      ? (await derivePasswordFpcInstance(passwordFpcParams, admin)).address.toString()
      : undefined,
  }

  const plan = planFundRun({
    network,
    slot,
    recipients: options.recipients,
    amount: options.amount,
    threshold: options.threshold,
  })
  for (const target of plan.fund) {
    if (!(await deps.node.getContract(AztecAddress.fromStringUnsafe(target.address)))) {
      throw new Error(
        `nothing is deployed at ${target.address} (${target.alias}) on ${network} — bridging to ` +
          `it would strand the fee juice. Run the deploy first, or name a live FPC with --recipient.`,
      )
    }
  }
  console.log(describePlan(plan))

  // The PasswordFPC first: the claims below pay through it.
  let fees: FeePolicy = { kind: "sponsored" }
  if (passwordFpcParams) {
    const result = await refuelPasswordFpc(deps, {
      ...passwordFpcParams,
      // No refuel target means the operator named other FPCs only: the PasswordFPC still pays for
      // their claims, so it is checked, never bridged, with a zero threshold.
      threshold: plan.refuel?.threshold ?? 0n,
      bridgeAmount: plan.refuel?.amount ?? 0n,
    })
    if (plan.fund.length > 0 && result.balanceAfter === 0n) {
      throw new Error(
        `PasswordFPC ${result.instance.address.toString()} is empty and would pay for the other ` +
          `claims — fund it first (--recipient ${result.instance.address.toString()})`,
      )
    }
    fees = await passwordFpcFeePolicy(
      deps.node,
      { instance: result.instance, artifact: passwordFpcArtifact, created: false },
      passwordFpcParams.password,
    )
  }

  if (plan.fund.length === 0) return plan

  const l1 = isSandbox
    ? {}
    : { l1FunderKey: env.l1FunderKey, l1RpcUrl: env.l1RpcUrl, l1ChainId: env.l1ChainId }
  const steps: Steps = Object.fromEntries(
    plan.fund.map((target): [string, StepSpec] => [
      `fund:${target.alias}`,
      {
        kind: "fund",
        recipient: () => AztecAddress.fromStringUnsafe(target.address),
        threshold: target.threshold,
        amount: target.amount,
        from: (r) => r.account("admin"),
        ...l1,
      },
    ]),
  )
  const spec: DeploymentSpec<Steps> = {
    node: isSandbox ? env.nodeUrl : createNode(env.nodeUrl, AZTEC_NODE_API_KEY),
    local: isSandbox,
    label: `${network}/${version} fund`,
    salt,
    // The deploy's own state directory: a claim this run strands is resumed by either run.
    stateDir,
    accounts: { admin: { secret: env.adminSecretKey, salt: Fr.ZERO } },
    steps,
    fees,
  }
  await runDeployment(spec)
  return plan
}

/** The pinned ClaimFPC address, when the oxide manifest pointer is set; explicit recipients need none. */
async function resolveClaimFpcPin(network: Network): Promise<string | undefined> {
  if (!process.env.OXIDE_MANIFEST_URL || !process.env.OXIDE_PORTAL) return undefined
  const { tuple } = await loadOxideTupleForDeploy(network)
  return requireClaimFpcPin(network, tuple).address
}

function describeTarget(target: FundTarget): string {
  const fj = (wei: bigint) => `${wei / 10n ** 18n} FJ`
  return `  ${target.alias.padEnd(12)} ${target.address}  top up ${fj(target.amount)} below ${fj(target.threshold)}`
}

export function describePlan(plan: FundPlan): string {
  const lines = ["Fund plan:"]
  if (plan.refuel) lines.push(`${describeTarget(plan.refuel)}  (self-paid refuel)`)
  for (const target of plan.fund) lines.push(describeTarget(target))
  return lines.join("\n")
}
