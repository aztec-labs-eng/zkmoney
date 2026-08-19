/**
 * The per-network OxideAccountFactory decision for `deployContracts`. Off mainnet the oxide
 * manifest is the factory source, unchanged. On mainnet oxide ships no 4337 stack — the prod
 * manifest's `accountFactory` is a zero/absent placeholder — so the factory is ours: the recorded
 * `l1Addresses.mainnet.factory` is authoritative (see registryRecord.ts), and only an explicitly
 * armed run with a cleanly missing key CREATE-deploys a new one. A fresh deploy is provision-only:
 * the caller must stop before any L2 work so the address can propagate (account-service SSM, the
 * committed record, the published registry) before anything binds it.
 */

import { createPublicClient, createWalletClient, http } from "viem"
import type { Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { mainnet } from "viem/chains"
import { deployOxideAccountFactory } from "@oxide/l1-contracts"
import { L1_CHAIN_ID, Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { resolveRecordedMainnetFactory, saveL1FactoryAddress } from "./registryRecord.js"

export const ALLOW_MAINNET_FACTORY_DEPLOY_ENV = "ALLOW_MAINNET_FACTORY_DEPLOY"

/** The read surface the checks need; viem's PublicClient satisfies it structurally. */
export interface L1ReadClient {
  getChainId(): Promise<number>
  getCode(args: { address: Hex }): Promise<Hex | undefined>
}

export interface ResolvedAccountFactory {
  factory: Hex
  /** True when this run CREATE-deployed the factory — the caller must stop before any L2 work. */
  provisioned: boolean
}

export interface ResolveAccountFactoryOptions {
  network: Network
  tuple: OxideEnvTuple
  registryPath: string
  version: string
  /** The resolved chain id the run believes it is on; the live value must agree. */
  expectedChainId: number
  l1RpcUrl: string
  /** Signs the CREATE when a fresh deploy is armed (resolveEnv's L1_PRIVATE_KEY). */
  l1FunderKey?: Hex
  l1: L1ReadClient
  /** The CREATE itself, injectable for tests. */
  deployFactory?: () => Promise<Hex>
}

async function deployMainnetFactory(l1RpcUrl: string, l1FunderKey: Hex): Promise<Hex> {
  const transport = http(l1RpcUrl)
  const publicClient = createPublicClient({ chain: mainnet, transport })
  const walletClient = createWalletClient({
    account: privateKeyToAccount(l1FunderKey),
    chain: mainnet,
    transport,
  })
  return deployOxideAccountFactory(walletClient, publicClient)
}

export async function resolveAccountFactoryForDeploy(
  opts: ResolveAccountFactoryOptions,
): Promise<ResolvedAccountFactory> {
  const { network, tuple } = opts

  if (network !== Network.MAINNET) {
    if (!tuple.registry || !tuple.accountFactory || !tuple.l2Token) {
      throw new Error(
        "oxide manifest lacks registry / accountFactory / l2Token — ClaimFPC cannot bind its " +
          "eligibility constants without them",
      )
    }
    return { factory: tuple.accountFactory as Hex, provisioned: false }
  }

  // Mainnet: the manifest still supplies the registry + token constants, never the factory.
  if (!tuple.registry || !tuple.l2Token) {
    throw new Error(
      "oxide manifest lacks registry / l2Token — ClaimFPC cannot bind its eligibility constants " +
        "without them (the mainnet factory comes from the registry record, not the manifest)",
    )
  }

  // The live chain id is canonical: it must agree with both the constant and whatever the caller
  // resolved from flags/env, and it is what the caller feeds into everything downstream — a wrong
  // RPC or a wrong override must never reach a transaction or ClaimFPC's domain separator.
  const liveChainId = await opts.l1.getChainId()
  if (liveChainId !== L1_CHAIN_ID.MAINNET || liveChainId !== opts.expectedChainId) {
    throw new Error(
      `L1 RPC reports chain id ${liveChainId}, expected mainnet (${L1_CHAIN_ID.MAINNET}` +
        `${
          opts.expectedChainId !== L1_CHAIN_ID.MAINNET
            ? `, resolved override ${opts.expectedChainId}`
            : ""
        }) — refusing to proceed`,
    )
  }

  const recorded = resolveRecordedMainnetFactory(opts.registryPath, opts.version)
  if (recorded !== undefined) {
    const code = await opts.l1.getCode({ address: recorded as Hex })
    if (!code || code === "0x") {
      throw new Error(
        `recorded mainnet factory ${recorded} carries no code on this chain — wrong RPC or a ` +
          "corrupt record; refusing to bind it",
      )
    }
    console.log(`   ♻️  Reusing recorded mainnet factory ${recorded}`)
    return { factory: recorded as Hex, provisioned: false }
  }

  // Exactly "1": this arms an irreversible CREATE, so no generic truthy rendering may trip it.
  if (process.env[ALLOW_MAINNET_FACTORY_DEPLOY_ENV] !== "1") {
    throw new Error(
      "l1Addresses.mainnet.factory is not recorded. The steady state is a recorded factory, so " +
        "this usually means the registry record lost the slot — restore the value from " +
        "account-service SSM or the published registry instead of deploying a replacement. To " +
        `deliberately deploy a brand-new factory, set ${ALLOW_MAINNET_FACTORY_DEPLOY_ENV}=1.`,
    )
  }
  if (!opts.l1FunderKey) {
    throw new Error("L1_PRIVATE_KEY is required to deploy the mainnet factory")
  }

  const deploy =
    opts.deployFactory ?? (() => deployMainnetFactory(opts.l1RpcUrl, opts.l1FunderKey!))
  const factory = await deploy()
  // Log before anything else: a later failure must never orphan the only copy of the address.
  console.log(`   🏭 OxideAccountFactory deployed at ${factory}`)
  const deployedCode = await opts.l1.getCode({ address: factory })
  if (!deployedCode || deployedCode === "0x") {
    throw new Error(
      `deployed factory ${factory} carries no code — the deployment did not land (reorg or a ` +
        "failed receipt); nothing was recorded",
    )
  }
  try {
    saveL1FactoryAddress(factory, {
      network,
      version: opts.version,
      registryPath: opts.registryPath,
    })
  } catch (err) {
    throw new Error(
      `factory deployed at ${factory} but recording it failed: ` +
        `${err instanceof Error ? err.message : err}. Write l1Addresses.mainnet.factory = ` +
        `${factory} into the registry record by hand — do NOT re-run armed, that would deploy ` +
        "another factory.",
    )
  }
  return { factory, provisioned: true }
}
