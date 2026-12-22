import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { FrozenDepositDescriptor } from "@obsidion/core/types"
import type { Address } from "viem"
import { foundry } from "viem/chains"
import type { OxideTokenSandbox } from "../../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import type { SoftwareWebauthnKey } from "../../../../sdk/test/utils/wallet/softwareWebauthn.js"
import { installEthUsdFeed } from "./fixture"
import { startV5Bundle, type V5Bundle } from "./v5Bundle"
import { fundAndFreezeV5Source, startV5Source } from "./v5Runner"

const L1_URL = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"

const V5_CONTRACTS = { network: "sandbox", contracts: {} }

export async function prepareV5FrozenSource(
  sandbox: OxideTokenSandbox,
  { secret, passkey }: { secret: Fr; passkey: SoftwareWebauthnKey },
) {
  const { relayerWallet, l1Deployment: d } = sandbox.oxideStack
  const v5 = await startV5Source({ l1RpcUrl: L1_URL, underlying: d.testToken })
  await installEthUsdFeed(sandbox)
  const descriptors: FrozenDepositDescriptor[] = []
  let bundle: V5Bundle | undefined
  const stop = async () => {
    await bundle?.close()
    await v5.stop()
  }
  try {
    bundle = await startV5Bundle({
      nodeUrl: v5.nodeUrl,
      l1RpcUrl: L1_URL,
      enclaveUrl: v5.tuple.enclaveUrl!,
      passkey,
      deposits: async () => descriptors,
    })
    const secretKey = secret.toString()
    const address = await bundle.accountAddress({
      secretKey,
      network: V5_CONTRACTS.network,
      contracts: V5_CONTRACTS,
    })
    await bundle.close()
    bundle = undefined
    const frozen = await fundAndFreezeV5Source(v5, {
      l1RpcUrl: L1_URL,
      l1: relayerWallet,
      owner: AztecAddress.fromStringUnsafe(address),
      destinationRollup: (
        await sandbox.node.getNodeInfo()
      ).l1ContractAddresses.rollupAddress.toString() as Address,
      readFrom: "snapshot",
    })
    descriptors.push(...frozen.descriptors)
    bundle = await startV5Bundle({
      nodeUrl: frozen.nodeUrl,
      l1RpcUrl: L1_URL,
      enclaveUrl: v5.tuple.enclaveUrl!,
      passkey,
      deposits: async () => descriptors,
    })
    const opened = await bundle.open({
      secretKey,
      l1ChainId: foundry.id,
      network: V5_CONTRACTS.network,
      contracts: V5_CONTRACTS,
      proverEnabled: false,
    })
    if (opened !== address) throw new Error("The v5 bundle derives two addresses for one account")
    return { ...frozen, tuple: v5.tuple, bundle, address, stop }
  } catch (error) {
    await stop().catch((cleanup: unknown) =>
      console.error("Stopping the v5 source failed", cleanup),
    )
    throw error
  }
}

export type V5FrozenSource = Awaited<ReturnType<typeof prepareV5FrozenSource>>
