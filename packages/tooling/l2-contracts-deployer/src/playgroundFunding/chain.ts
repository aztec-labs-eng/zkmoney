import { readFileSync } from "node:fs"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createAztecNodeClient, waitForTx } from "@aztec-labs/aztec.js/node"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import { runDeployment } from "@aztec-labs/aztec/deploy"
import { computeFeePayerBalanceStorageSlot } from "@aztec-labs/protocol-contracts/fee-juice"
import { DEFAULT_CONTRACTS, L1_CHAIN_ID, Network } from "@obsidion/core/constants"
import {
  playgroundNodeTransport,
  type PlaygroundNodeBinding,
} from "@obsidion/l1-deployer/playground-node"
import { getHardcodedArtifact } from "@obsidion/sdk"
import { createPublicClient, http, parseAbi, type Hex } from "viem"
import { claimFpcFundingStep } from "../claimFpcFundingStep.js"
import { passwordFpcFeePolicy } from "../fpc/bootstrapPasswordFpc.js"
import type { ActiveTarget } from "./targets.js"

const approved = JSON.parse(
  readFileSync(
    new URL("../../../../../targets/playground-sources/global-dev.json", import.meta.url),
    "utf8",
  ),
) as { l1: { genesisHash: Hex; registryAddress: Hex } }
const registry = approved.l1.registryAddress
const l1ChainId = L1_CHAIN_ID.SEPOLIA
const registryAbi = parseAbi(["function getRollup(uint256) view returns (address)"])
const portalAbi = parseAbi(["function ROLLUP() view returns (address)"])

export async function playgroundChain(
  target: ActiveTarget,
  secrets: {
    node: PlaygroundNodeBinding
    l1RpcUrl: string
    signing: () => { admin: string; password: string }
  },
  stateDir: string,
) {
  if (secrets.node.url !== target.nodeUrl) {
    throw new Error("Active wallet node does not match its deployed configuration")
  }
  const node = createAztecNodeClient(secrets.node.url, {
    fetch: playgroundNodeTransport(secrets.node, undefined, "funding"),
  })
  const l1 = createPublicClient({
    transport: http(secrets.l1RpcUrl, { timeout: 30_000, fetchOptions: { redirect: "error" } }),
  })
  const recipient = AztecAddress.fromStringUnsafe(target.recipient)
  const feePayer = AztecAddress.fromStringUnsafe(target.passwordFpc)
  const [info, chain, genesis, rollup, portalRollup, instance, passwordFpc] = await Promise.all([
    node.getNodeInfo(),
    l1.getChainId(),
    l1.getBlock({ blockNumber: 0n }),
    l1.readContract({
      address: registry,
      abi: registryAbi,
      functionName: "getRollup",
      args: [BigInt(target.rollup)],
    }),
    l1.readContract({ address: target.portal, abi: portalAbi, functionName: "ROLLUP" }),
    node.getContract(recipient, "checkpointed"),
    node.getContract(feePayer, "checkpointed"),
  ])
  if (
    chain !== l1ChainId ||
    genesis.hash !== approved.l1.genesisHash ||
    info.l1ChainId !== l1ChainId ||
    String(info.rollupVersion) !== target.rollup ||
    info.l1ContractAddresses.registryAddress.toString() !== registry ||
    info.l1ContractAddresses.rollupAddress.isZero() ||
    info.l1ContractAddresses.rollupAddress.toString() !== rollup.toLowerCase() ||
    portalRollup.toLowerCase() !== rollup.toLowerCase()
  ) {
    throw new Error("Live Portal, Registry and node do not match the assigned Sepolia rollup")
  }
  if (info.l1ContractAddresses.feeAssetHandlerAddress?.isZero() === false) {
    throw new Error("ClaimFPC maintenance does not use the fee-asset faucet")
  }
  if (
    !instance ||
    instance.address.toString() !== target.recipient ||
    instance.salt.toString() !== target.salt ||
    instance.currentContractClassId.toString() !== target.classId
  ) {
    throw new Error("Registered ClaimFPC does not match the wallet class and DAI manifest salt")
  }
  if (
    !passwordFpc ||
    passwordFpc.address.toString() !== target.passwordFpc ||
    passwordFpc.currentContractClassId.toString() !== target.passwordFpcClass
  ) {
    throw new Error("Registered PasswordFPC does not match the active wallet")
  }
  const { feeJuice } = await node.getProtocolContractAddresses()
  const slot = await computeFeePayerBalanceStorageSlot(recipient)
  return {
    rollup: rollup.toLowerCase(),
    balance: async () => (await node.getPublicStorageAt("latest", feeJuice, slot)).toBigInt(),
    waitForCheckpoint: async (hash: string) => {
      const receipt = await waitForTx(node, TxHash.fromString(hash), {
        waitForStatus: TxStatus.CHECKPOINTED,
        timeout: 120,
        dontThrowOnRevert: true,
      }).catch(() => {
        throw new Error("ClaimFPC claim did not reach a checkpoint")
      })
      if (receipt.txHash.toString() !== hash || !receipt.hasExecutionSucceeded()) {
        throw new Error("ClaimFPC claim did not succeed")
      }
    },
    run: async (reporter: NonNullable<Parameters<typeof runDeployment>[0]["reporter"]>) => {
      const signing = secrets.signing()
      const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.passwordFPC)
      const fees = await passwordFpcFeePolicy(
        node,
        { instance: { ...passwordFpc, address: feePayer }, artifact, created: false },
        signing.password,
      )
      return runDeployment({
        node,
        local: false,
        stateDir,
        accounts: { admin: { secret: Fr.fromString(signing.admin), salt: Fr.ZERO } },
        fees,
        steps: {
          "fund:claimFpc": claimFpcFundingStep(Network.TESTNET, {
            recipient: () => recipient,
            from: (resolve) => {
              const sender = resolve.account("admin")
              if (sender.toString() !== target.admin) throw new Error("Wallet admin does not match")
              return sender
            },
          }),
        },
        reporter,
      })
    },
  }
}
