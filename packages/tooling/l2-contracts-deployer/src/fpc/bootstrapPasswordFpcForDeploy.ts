/**
 * Deploy-side entry point for the PasswordFPC bootstrap: stands up the node client, wallet, admin
 * account, L1 client and claim store, runs the bootstrap, and hands back the fee policy the deploy
 * graph pays through. The fund run builds the same plumbing to refuel a live instance.
 *
 * Kept out of `deploy.ts` so the declarative spec stays the readable part of that file, and free of
 * framework imports so it can run before `runDeployment`.
 */
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { Fr } from "@aztec/aztec.js/fields"
import { isL1ToL2MessageReady, waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import type { AztecNode } from "@aztec/aztec.js/node"
import { createLogger } from "@aztec/foundation/log"
import { retryUntil } from "@aztec/foundation/retry"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import { GasSettings } from "@aztec/stdlib/gas"
import { createAztecNodeDebugClient } from "@aztec/stdlib/interfaces/client"
import { getDeployAdminAccount, ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { createNode } from "@obsidion/sdk"
import { fileBootstrapClaimStore, type ChainIdentity } from "./bootstrapClaimStore.js"
import {
  bootstrapPasswordFpc,
  graphGasSettings,
  passwordFpcFeePolicy,
  type BootstrapDeps,
} from "./bootstrapPasswordFpc.js"
import { FeeJuiceBridgeHandler } from "./FeeJuiceBridgeHandler.js"

const log = createLogger("backend:passwordfpc-bootstrap")

/** How long to wait for a bridged message to become consumable. */
const MESSAGE_READY_TIMEOUT_SECONDS = 900

/** Sandbox mines on demand, so its clock is warped one slot per check rather than polled. */
const WARP_POLL_INTERVAL_SECONDS = 1

export interface DeployBootstrapOptions {
  nodeUrl: string
  nodeApiKey?: string
  adminSecretKey: Fr
  l1FunderKey?: string
  l1RpcUrl?: string
  l1ChainId?: number
  salt: Fr
  password: string
  maxFee: bigint
  threshold: bigint
  bridgeAmount: bigint
  artifact: ContractArtifact
  /** Where the claim record lives — the deploy's own per-network state directory. */
  stateDir: string
  /** Sandbox drives its own blocks; a wall-clock chain only needs polling. */
  local?: boolean
}

/**
 * Guard the gas settings against the FPC's own ceiling before anything is sent.
 *
 * The contract asserts over `gasLimits + teardownGasLimits`, while `GasSettings.getFeeLimit()`
 * covers `gasLimits` alone — so a check built on the latter accepts settings the contract then
 * rejects in private, killing the deploy with no in-place remedy: a different `max_fee` is a
 * different address, which is another bootstrap.
 */
export function assertWithinFpcMaxFee(gasSettings: GasSettings, maxFee: bigint): void {
  const daGas = BigInt(gasSettings.gasLimits.daGas + gasSettings.teardownGasLimits.daGas)
  const l2Gas = BigInt(gasSettings.gasLimits.l2Gas + gasSettings.teardownGasLimits.l2Gas)
  const worstCase =
    daGas * gasSettings.maxFeesPerGas.feePerDaGas + l2Gas * gasSettings.maxFeesPerGas.feePerL2Gas
  if (worstCase > maxFee) {
    throw new Error(
      `PasswordFPC would reject these gas settings: worst-case fee ${worstCase} exceeds max_fee ${maxFee}. ` +
        `Lower the declared gas limits — raising max_fee moves the FPC's address.`,
    )
  }
}

/**
 * Ripen an L1→L2 message on a chain that only mines when a transaction arrives, by warping its
 * clock a slot at a time. The same loop the framework's own sandbox fund steps use.
 */
export async function warpUntilMessageReady(
  node: AztecNode,
  nodeUrl: string,
  messageHash: Fr,
  timeoutSeconds = MESSAGE_READY_TIMEOUT_SECONDS,
): Promise<void> {
  const debug = Object.assign({}, node, createAztecNodeDebugClient(nodeUrl))
  const { slotDuration } = await node.getL1Constants()
  await retryUntil(
    async () => {
      if (await isL1ToL2MessageReady(node, messageHash)) return true
      await debug.warpL2TimeAtLeastBy(slotDuration)
      return undefined
    },
    `L1->L2 message ${messageHash.toString()}`,
    timeoutSeconds,
    WARP_POLL_INTERVAL_SECONDS,
  )
}

/** The chain-side half of {@link DeployBootstrapOptions}: everything but the instance parameters. */
export type PasswordFpcBridgeOptions = Pick<
  DeployBootstrapOptions,
  | "nodeUrl"
  | "nodeApiKey"
  | "adminSecretKey"
  | "l1FunderKey"
  | "l1RpcUrl"
  | "l1ChainId"
  | "stateDir"
  | "local"
>

/**
 * Node client, wallet, admin, L1 bridge, message wait and claim store: what a bootstrap and a
 * refuel both need to move fee juice to a PasswordFPC.
 */
export async function passwordFpcBridgeDeps(
  options: PasswordFpcBridgeOptions,
): Promise<BootstrapDeps> {
  // Off sandbox the funder key is required and never defaulted. On sandbox it is anvil's dev key,
  // mirroring the framework's own resolution.
  if (!options.l1RpcUrl || options.l1ChainId === undefined) {
    throw new Error("PasswordFPC bridging needs an L1 RPC URL and chain id")
  }
  if (!options.local && !options.l1FunderKey) {
    throw new Error("PasswordFPC bridging needs an L1 funder key — it bridges fee juice to the FPC")
  }

  const node = createNode(options.nodeUrl, options.nodeApiKey)
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled: !options.local })
  const admin = await getDeployAdminAccount(wallet, options.adminSecretKey)
  const l1 = options.l1FunderKey
    ? FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(
        options.l1FunderKey as `0x${string}`,
        options.l1RpcUrl,
        options.l1ChainId,
      )
    : FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
        ANVIL_TEST_MNEMONIC,
        0,
        options.l1RpcUrl,
        options.l1ChainId,
      )
  const chain = await resolveChainIdentity(node, l1)
  const portalManager = await L1FeeJuicePortalManager.new(node, l1, log)

  return {
    node,
    wallet,
    admin,
    store: fileBootstrapClaimStore(options.stateDir),
    chain,
    bridge: async (recipient, amount) => {
      // Sandbox's funder starts with no fee-juice asset and has a faucet; a real network's funder
      // must already hold it. Either way the bridge moves exactly `amount`, so the recorded claim
      // and the caller's threshold arithmetic agree on every network.
      if (options.local) await mintUntilFunded(portalManager, l1.account.address, amount)
      return await portalManager.bridgeTokensPublic(recipient, amount, false)
    },
    awaitMessageReady: async (messageHash: Fr) => {
      if (options.local) {
        await warpUntilMessageReady(node, options.nodeUrl, messageHash)
      } else {
        await waitForL1ToL2MessageReady(node, messageHash, {
          timeoutSeconds: MESSAGE_READY_TIMEOUT_SECONDS,
        })
      }
    },
  }
}

/** Bootstrap the payer and return the fee policy the deploy graph pays through. */
export async function bootstrapPasswordFpcForDeploy(options: DeployBootstrapOptions) {
  const deps = await passwordFpcBridgeDeps(options)

  // Preflight, before a single wei is bridged: if the settings the graph will declare exceed the
  // FPC's immutable ceiling, the constructor rejects in private and a raised ceiling is a different
  // address — so there is no in-place remedy once the deposit is spent.
  assertWithinFpcMaxFee(await graphGasSettings(deps.node), options.maxFee)

  const result = await bootstrapPasswordFpc(deps, {
    salt: options.salt,
    password: options.password,
    maxFee: options.maxFee,
    threshold: options.threshold,
    bridgeAmount: options.bridgeAmount,
    artifact: options.artifact,
  })

  const fees = await passwordFpcFeePolicy(deps.node, result, options.password)

  log.info(
    `PasswordFPC ${result.instance.address.toString()} ${result.created ? "bootstrapped" : "already live"}`,
  )
  return { result, fees }
}

/**
 * What a claim record is bound to. Chain id alone is not identity — every local chain is 31337 and
 * a deterministic redeploy reuses addresses — so the L1 genesis hash and the rollup go in too.
 */
async function resolveChainIdentity(
  node: AztecNode,
  l1: { getChainId: () => Promise<number>; getBlock: (args: never) => Promise<{ hash: string }> },
): Promise<ChainIdentity> {
  const info = await node.getNodeInfo()
  const l1ChainId = await l1.getChainId()
  if (l1ChainId !== info.l1ChainId) {
    throw new Error(
      `the L1 RPC reports chain ${l1ChainId} but the node was built against ${info.l1ChainId} — ` +
        `they must be the same chain`,
    )
  }
  const genesis = await l1.getBlock({ blockNumber: 0n } as never)
  return {
    l1ChainId: l1ChainId.toString(),
    l1GenesisHash: genesis.hash,
    rollupAddress: info.l1ContractAddresses.rollupAddress.toString(),
    portal: info.l1ContractAddresses.feeJuicePortalAddress.toString(),
  }
}

/** Top the sandbox funder up to `amount`; the faucet mints a fixed quantity per call. */
async function mintUntilFunded(
  portalManager: L1FeeJuicePortalManager,
  signer: `0x${string}`,
  amount: bigint,
): Promise<void> {
  const tokenManager = portalManager.getTokenManager()
  const mintAmount = await tokenManager.getMintAmount()
  if (mintAmount <= 0n) {
    throw new Error("the fee-asset faucet mints nothing — cannot fund the sandbox bridge")
  }
  let balance = await tokenManager.getL1TokenBalance(signer)
  // Bounded: each mint must move the balance, and the deficit fixes how many are needed.
  const attempts = Number((amount - balance + mintAmount - 1n) / mintAmount) + 1
  for (let i = 0; balance < amount && i < attempts; i++) {
    await tokenManager.mint(signer)
    const next = await tokenManager.getL1TokenBalance(signer)
    if (next <= balance) {
      throw new Error(`fee-asset mint did not raise the balance of ${signer} (still ${next})`)
    }
    balance = next
  }
  if (balance < amount) {
    throw new Error(`could not mint ${amount} fee juice for ${signer}; reached ${balance}`)
  }
}
