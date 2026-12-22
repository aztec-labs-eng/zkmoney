import { L1FeeJuicePortalManager } from "@aztec-labs/aztec.js/ethereum"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { isL1ToL2MessageReady, waitForL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { createLogger } from "@aztec-labs/foundation/log"
import { retryUntil } from "@aztec-labs/foundation/retry"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { GasSettings } from "@aztec-labs/stdlib/gas"
import { createAztecNodeDebugClient } from "@aztec-labs/stdlib/interfaces/client"
import { getDeployAdminAccount, ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { createNode } from "@obsidion/sdk"
import { fileBootstrapClaimStore, type ChainIdentity } from "./bootstrapClaimStore.js"
import {
  bootstrapPasswordFpc,
  graphGasSettings,
  passwordFpcFeePolicy,
} from "./bootstrapPasswordFpc.js"
import { FeeJuiceBridgeHandler } from "./FeeJuiceBridgeHandler.js"

const log = createLogger("backend:passwordfpc-bootstrap")

const MESSAGE_READY_TIMEOUT_SECONDS = 900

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
  stateDir: string
  local?: boolean
}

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

export async function bootstrapPasswordFpcForDeploy(options: DeployBootstrapOptions) {
  if (!options.l1RpcUrl || options.l1ChainId === undefined) {
    throw new Error("PasswordFPC bootstrap needs an L1 RPC URL and chain id — it bridges fee juice")
  }
  if (!options.local && !options.l1FunderKey) {
    throw new Error(
      "PasswordFPC bootstrap needs an L1 funder key — it bridges fee juice to the FPC",
    )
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

  assertWithinFpcMaxFee(await graphGasSettings(node), options.maxFee)

  const chain = await resolveChainIdentity(node, l1)
  const portalManager = await L1FeeJuicePortalManager.new(node, l1, log)

  const result = await bootstrapPasswordFpc(
    {
      node,
      wallet,
      admin,
      store: fileBootstrapClaimStore(options.stateDir),
      chain,
      bridge: async (recipient, amount) => {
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

  log.info(
    `PasswordFPC ${result.instance.address.toString()} ${
      result.created ? "bootstrapped" : "already live"
    }`,
  )
  return { result, fees }
}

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
