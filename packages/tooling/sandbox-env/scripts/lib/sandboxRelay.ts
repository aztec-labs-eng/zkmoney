/**
 * aztec-relay on the sandbox: its L1 contracts and L2 ledger, the FeeSplitter of a stack the sandbox deploys contract by
 * contract, and an app's relay balance.
 */
import type { Account } from "@aztec-labs/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { L1TokenManager } from "@aztec-labs/aztec.js/ethereum"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createLogger } from "@aztec-labs/aztec.js/log"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import {
  OxideWithdrawerAbi,
  OxideWithdrawerBytecode,
  ProofTimestamperAbi,
  ProofTimestamperBytecode,
  RelayExecutorAbi,
  RelayExecutorBytecode,
  RelayVaultAbi,
  RelayVaultBytecode,
} from "@aztec-relay/l1-contracts"
import {
  RelayLedgerContract,
  ensureContractRegisteredInPXE,
  getRelayLedgerArtifact,
} from "@obsidion/contracts"
import { FeeSplitterAbi, FeeSplitterBytecode } from "@obsidion/l1-contracts/artifacts.js"
import { waitForSandboxL1ToL2Message } from "@obsidion/sdk"
import type { ObsidionWalletTest } from "@obsidion/sdk/test"
import type { SandboxRelay } from "../sandboxManifest.js"
import {
  getContractAddress,
  isAddressEqual,
  keccak256,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem"

const AZTEC = 10n ** 18n

/**
 * What a deploy deposits as the ClaimFPC's relay balance, which each relay holds its max cost out of: no fees reach
 * the FeeSplitter of a new sandbox.
 */
export const SANDBOX_RELAY_BALANCE = 100_000n * AZTEC

/** Sends the L2 txs of a deploy. */
export interface L2Deployer {
  wallet: ObsidionWalletTest
  from: Account
  paymentMethod: FeePaymentMethod
}

async function deploy(
  client: ExtendedViemWalletClient,
  abi: Abi,
  bytecode: Hex,
  args: unknown[] = [],
): Promise<Address> {
  const hash = await client.deployContract({ abi, bytecode, args })
  const receipt = await client.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success" || !receipt.contractAddress) {
    throw new Error(`L1 deploy ${hash} failed`)
  }
  return receipt.contractAddress
}

export async function mined(client: ExtendedViemWalletClient, hash: Hex) {
  const receipt = await client.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success") throw new Error(`L1 tx ${hash} reverted`)
  return receipt
}

/**
 * Deploys aztec-relay's contracts for `rollup`, in the order of its own deploy script. The ledger's address commits
 * to the vault and the vault's constructor takes the ledger, so the vault's address is read from its deployer's
 * nonce. `client`'s account must send nothing else meanwhile: sandbox-publisher.sh keeps the sequencer off its key.
 */
export async function deploySandboxRelay(
  client: ExtendedViemWalletClient,
  rollup: Address,
  l2: L2Deployer,
): Promise<SandboxRelay> {
  console.log("Deploying aztec-relay's contracts...")
  const from = client.account.address
  const relayExecutor = await deploy(client, RelayExecutorAbi, RelayExecutorBytecode, [rollup])
  const timestamper = await deploy(client, ProofTimestamperAbi, ProofTimestamperBytecode, [rollup])
  const predicted = getContractAddress({
    from,
    nonce: BigInt(await client.getTransactionCount({ address: from, blockTag: "pending" })),
  })
  const ledger = RelayLedgerContract.deploy(l2.wallet, await getRelayLedgerArtifact(), {
    immutablesHash: EthAddress.fromString(predicted).toField(),
    salt: Fr.ZERO,
    universalDeploy: true,
  })
  const relayLedger = (await ledger.getAddress()).toString()
  const relayVault = await deploy(client, RelayVaultAbi, RelayVaultBytecode, [
    relayExecutor,
    timestamper,
    relayLedger,
  ])
  if (!isAddressEqual(relayVault, predicted)) {
    throw new Error(`the RelayVault landed at ${relayVault}, not at the predicted ${predicted}`)
  }
  const oxideWithdrawer = await deploy(client, OxideWithdrawerAbi, OxideWithdrawerBytecode)
  await ledger.send({ from: l2.from.getAddress(), fee: { paymentMethod: l2.paymentMethod } })
  return { relayLedger, relayVault, relayExecutor, oxideWithdrawer }
}

/** The relay seed zk.money's run_local_root takes: each L1 contract with its runtime's hash, and the ledger. */
export async function relaySeed(client: ExtendedViemWalletClient, relay: SandboxRelay) {
  const pin = async (address: string) => {
    const code = await client.getCode({ address: address as Address })
    if (!code) throw new Error(`no code at ${address}`)
    return { address, codeHash: keccak256(code) }
  }
  return {
    vault: await pin(relay.relayVault),
    executor: await pin(relay.relayExecutor),
    oxideWithdrawer: await pin(relay.oxideWithdrawer),
    ledger: relay.relayLedger,
  }
}

/** Deploys the FeeSplitter of `fpc`, with the ratio of the deployed networks: 80% to its relay balance. */
export async function deploySandboxFeeSplitter(
  client: ExtendedViemWalletClient,
  relayVault: string,
  fpc: string,
): Promise<Address> {
  console.log("Deploying the FeeSplitter...")
  return deploy(client, FeeSplitterAbi, FeeSplitterBytecode, [relayVault, fpc, 8_000n])
}

/**
 * Adds `amount` of the fee asset to `app`'s relay balance: mints it from the local network's handler, deposits it in
 * the vault, and consumes the vault's credit on the ledger. `nodeUrl` is the node's, whose debug RPC mines blocks
 * until the credit's message can be consumed.
 */
export async function depositRelayBalance(c: {
  client: ExtendedViemWalletClient
  node: AztecNode
  nodeUrl: string
  l2: L2Deployer
  relay: Pick<SandboxRelay, "relayLedger" | "relayVault">
  app: AztecAddress
  amount: bigint
}): Promise<void> {
  const { client } = c
  const holder = client.account.address
  const vault = c.relay.relayVault as Address
  const tokens = await feeAssetTokens(client, c.node)
  // The handler mints a fixed sum a call.
  const minted = await tokens.getMintAmount()
  if (minted <= 0n) throw new Error("the fee asset's handler mints nothing")
  for (let held = await tokens.getL1TokenBalance(holder); held < c.amount; held += minted) {
    await tokens.mint(holder)
  }
  await tokens.approve(c.amount, vault, "RelayVault")
  const receipt = await mined(
    client,
    await client.writeContract({
      address: vault,
      abi: RelayVaultAbi,
      functionName: "deposit",
      args: [c.app.toString(), c.amount],
    }),
  )
  await creditRelayBalance({ ...c, receipt })
}

/** Mints the fee asset from the local network's handler. */
export async function feeAssetTokens(
  client: ExtendedViemWalletClient,
  node: AztecNode,
): Promise<L1TokenManager> {
  const l1 = await node.getL1ContractAddresses()
  return new L1TokenManager(
    l1.feeJuiceAddress,
    l1.feeAssetHandlerAddress,
    client,
    createLogger("sandbox:relay"),
  )
}

/** Consumes the credit of the vault deposit in `receipt` on the ledger, and returns its app and amount. */
export async function creditRelayBalance(c: {
  node: AztecNode
  nodeUrl: string
  l2: L2Deployer
  relay: Pick<SandboxRelay, "relayLedger">
  receipt: TransactionReceipt
}): Promise<{ app: Hex; amount: bigint }> {
  const { l2, receipt } = c
  const [credited] = parseEventLogs({
    abi: RelayVaultAbi,
    eventName: "Credited",
    logs: receipt.logs,
  })
  if (!credited) throw new Error(`no Credited event in L1 tx ${receipt.transactionHash}`)
  const { app, amount, messageIndex } = credited.args
  await waitForSandboxL1ToL2Message(c.node, Fr.fromHexString(credited.args.messageHash), {
    timeoutSeconds: 5 * 60,
    nodeUrl: c.nodeUrl,
  })
  const ledger = AztecAddress.fromStringUnsafe(c.relay.relayLedger)
  await ensureContractRegisteredInPXE(l2.wallet.pxe, c.node, ledger, getRelayLedgerArtifact)
  await RelayLedgerContract.at(ledger, await getRelayLedgerArtifact(), l2.wallet)
    .methods.credit(AztecAddress.fromStringUnsafe(app), amount, messageIndex)
    .send({ from: l2.from.getAddress(), fee: { paymentMethod: l2.paymentMethod } })
  return { app, amount }
}
