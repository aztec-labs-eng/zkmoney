/**
 * Deploy-side entry point for the PasswordFPC bootstrap: stands up the node client, wallet, admin
 * account, L1 client and claim store, runs the bootstrap, and hands back the fee policy the deploy
 * graph pays through.
 *
 * Kept out of `deploy.ts` so the declarative spec stays the readable part of that file, and free of
 * framework imports so it can run before `runDeployment`.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { createLogger } from "@aztec/foundation/log"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import { GasSettings } from "@aztec/stdlib/gas"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { createNode } from "@obsidion/sdk"
import { fileBootstrapClaimStore } from "./bootstrapClaimStore.js"
import { bootstrapPasswordFpc, passwordFpcFeePolicy } from "./bootstrapPasswordFpc.js"
import { getDeployAdminAccount } from "../adminAccount.js"
import { FeeJuiceBridgeHandler } from "./FeeJuiceBridgeHandler.js"

const log = createLogger("backend:passwordfpc-bootstrap")

/** How long to wait for a bridged message to become consumable on a wall-clock chain. */
const MESSAGE_READY_TIMEOUT_SECONDS = 900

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

/** Bootstrap the payer and return the fee policy the deploy graph pays through. */
export async function bootstrapPasswordFpcForDeploy(options: DeployBootstrapOptions) {
  if (!options.l1RpcUrl || options.l1ChainId === undefined || !options.l1FunderKey) {
    throw new Error(
      "PasswordFPC bootstrap needs an L1 funder key, RPC URL and chain id — it bridges fee juice to the FPC",
    )
  }

  const node = createNode(options.nodeUrl, options.nodeApiKey)
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled: !options.local })
  const admin = await getDeployAdminAccount(wallet, options.adminSecretKey)
  const l1 = FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(
    options.l1FunderKey as `0x${string}`,
    options.l1RpcUrl,
    options.l1ChainId,
  )

  const result = await bootstrapPasswordFpc(
    {
      node,
      wallet,
      admin,
      l1,
      store: fileBootstrapClaimStore(options.stateDir),
      awaitMessageReady: async (messageHash: Fr) => {
        await waitForL1ToL2MessageReady(node, messageHash, {
          timeoutSeconds: MESSAGE_READY_TIMEOUT_SECONDS,
        })
      },
    },
    {
      salt: options.salt,
      password: options.password,
      maxFee: options.maxFee,
      threshold: options.threshold,
      bridgeAmount: options.bridgeAmount,
      artifact: options.artifact,
    },
  )

  const fees = await passwordFpcFeePolicy(node, result, options.password)
  assertWithinFpcMaxFee(fees.paymentMethod.getGasSettings()!, options.maxFee)

  log.info(
    `PasswordFPC ${result.instance.address.toString()} ${result.created ? "bootstrapped" : "already live"}`,
  )
  return { result, fees }
}
