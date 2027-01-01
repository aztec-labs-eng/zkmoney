/**
 * aztec-relay on a test chain: its L1 contracts, its ledger, and a relayer in this process that a
 * test steps one poll at a time.
 */
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FeeAssetHandlerAbi } from "@aztec-foundation/l1-artifacts/FeeAssetHandlerAbi"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createEthereumChain } from "@aztec-labs/ethereum/chain"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  MockSweeperAbi,
  MockSweeperBytecode,
  OxideWithdrawerAbi,
  OxideWithdrawerBytecode,
  ProofTimestamperAbi,
  ProofTimestamperBytecode,
  RelayExecutorAbi,
  RelayExecutorBytecode,
  RelayVaultAbi,
  RelayVaultBytecode,
} from "@aztec-relay/l1-contracts"
import { createOxide } from "@aztec-relay/oxide"
import { PublicSubmitter, Relayer } from "@aztec-relay/relayer"
import { RelayLedgerContract, getRelayLedgerArtifact } from "@obsidion/contracts"
import { L1_RPC_URL as CORE_L1_RPC_URL } from "@obsidion/core/constants"
import { sharedStack } from "@obsidion/e2e-harness/suite-client"
import {
  createPublicClient,
  erc20Abi,
  getContractAddress,
  http,
  isAddressEqual,
  parseEventLogs,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"

import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { claimBaseFee, type RelayQuoteReads, type RelayReceipt } from "../../../src/relay/index.js"
import { L1_CHAIN_ID } from "../../../src/utils/constants.js"
import { waitForBridgeMessage } from "../helper.js"

const L1_RPC = process.env.SANDBOX_L1_RPC_URL || CORE_L1_RPC_URL.LOCAL
const ETH = 10n ** 18n

type L1Client = ReturnType<typeof createExtendedL1Client>

export interface RelayFixture {
  ledger: RelayLedgerContract
  ledgerArtifact: ContractArtifact
  vault: Address
  executor: Address
  /** An L1 contract whose `sweep(bytes32)` marks an id: the call the tests relay. */
  sweeper: Address
  /** aztec-relay's `OxideWithdrawer`: the L1 target of a burn's release. */
  oxideWithdrawer: Address
  /** The rollup's fee asset on L1, which pays for relays. */
  aztec: Address
  rollup: Address
  /** Signs the fixture's own L1 txs: the deploys, deposits and pushes. */
  l1: L1Client
  /** What a request's quote reads, with nothing kept between quotes. */
  quoteReads: RelayQuoteReads
  relayerAddress: Address
  /** One poll of the relayer: it finds new requests, runs what pays and claims what is proven. A
   *  relayer skips the requests mined before its first poll. */
  pollRelayer(): Promise<void>
}

/**
 * A client with ETH for gas and a key no other file signs with, so files that run side by side
 * share no nonce: the suite's key on a shared stack, and a key of its own elsewhere.
 */
export async function fundedL1Client(): Promise<L1Client> {
  const account = privateKeyToAccount(
    sharedStack() ? (process.env.E2E_L1_PRIVATE_KEY as Hex) : generatePrivateKey(),
  )
  const client = createExtendedL1Client(
    [L1_RPC],
    account,
    createEthereumChain([L1_RPC], L1_CHAIN_ID.LOCAL).chainInfo,
  )
  if (!sharedStack()) {
    await client.request({
      method: "anvil_setBalance",
      params: [account.address, `0x${(100n * ETH).toString(16)}`],
    } as never)
  }
  return client
}

/**
 * Deploys aztec-relay's contracts on the test chain, and builds a relayer for them. The relayer
 * releases burns when `enclaveUrl` names the enclave that co-signs a release.
 */
export async function setupRelay(
  wallet: ObsidionWalletTest,
  deployer: BaseAccount,
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod,
  { enclaveUrl }: { enclaveUrl?: string } = {},
): Promise<RelayFixture> {
  const l1 = await fundedL1Client()
  const addresses = await wallet.node.getL1ContractAddresses()
  const rollup = addresses.rollupAddress.toString() as Address

  const deploy = async (abi: Abi, bytecode: Hex, args: unknown[] = []): Promise<Address> => {
    const hash = await l1.deployContract({ abi, bytecode, args })
    const receipt = await l1.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success" || !receipt.contractAddress) {
      throw new Error(`L1 deploy ${hash} failed`)
    }
    return receipt.contractAddress
  }
  const executor = await deploy(RelayExecutorAbi, RelayExecutorBytecode, [rollup])
  const timestamper = await deploy(ProofTimestamperAbi, ProofTimestamperBytecode, [rollup])
  const sweeper = await deploy(MockSweeperAbi, MockSweeperBytecode)
  const oxideWithdrawer = await deploy(OxideWithdrawerAbi, OxideWithdrawerBytecode)

  // The ledger's address commits to the vault, and the vault's constructor takes the ledger: the
  // vault's address is known ahead from its deployer's nonce.
  const vault = getContractAddress({
    from: l1.account.address,
    nonce: BigInt(await l1.getTransactionCount({ address: l1.account.address })),
  })
  const ledgerArtifact = await getRelayLedgerArtifact()
  const deployment = RelayLedgerContract.deploy(wallet, ledgerArtifact, {
    immutablesHash: EthAddress.fromString(vault).toField(),
    salt: Fr.random(),
    universalDeploy: true,
  })
  const ledgerAddress = await deployment.getAddress()
  const deployedVault = await deploy(RelayVaultAbi, RelayVaultBytecode, [
    executor,
    timestamper,
    ledgerAddress.toString(),
  ])
  if (!isAddressEqual(deployedVault, vault)) {
    throw new Error(`the RelayVault landed at ${deployedVault}, not at the predicted ${vault}`)
  }
  const { contract: ledger } = await deployment.send({
    from: deployer.getAddress(),
    fee: { paymentMethod: sponsoredFeePaymentMethod },
  })

  const relayerAccount = privateKeyToAccount(generatePrivateKey())
  await l1.request({
    method: "anvil_setBalance",
    params: [relayerAccount.address, `0x${(100n * ETH).toString(16)}`],
  } as never)
  const relayerL1 = createPublicClient({ chain: l1.chain, transport: http(L1_RPC) })
  const relayer = new Relayer({
    node: wallet.node,
    l1: relayerL1,
    // The chain mines each tx as it arrives, so a short poll only bounds a wait that should not happen.
    submitter: new PublicSubmitter(relayerL1, relayerAccount, 20),
    ledger: ledger.address,
    vault,
    statePath: join(mkdtempSync(join(tmpdir(), "relayer-")), "state.json"),
    oxide:
      enclaveUrl === undefined
        ? undefined
        : createOxide({
            enclaveUrl,
            withdrawer: oxideWithdrawer,
            node: wallet.node,
            l1: relayerL1,
          }),
  })

  return {
    ledger,
    ledgerArtifact,
    vault,
    executor,
    sweeper,
    oxideWithdrawer,
    aztec: addresses.feeJuiceAddress.toString() as Address,
    rollup,
    l1,
    quoteReads: { l1, claimBaseFee: () => claimBaseFee(l1) },
    relayerAddress: relayerAccount.address,
    pollRelayer: () => relayer.runOnce(),
  }
}

/** Waits for an L1 tx of `relay.l1`'s account and returns its receipt. */
async function mined(relay: Pick<RelayFixture, "l1">, hash: Hex) {
  const receipt = await relay.l1.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success") throw new Error(`L1 tx ${hash} reverted`)
  return receipt
}

/** A credit the vault sent to the ledger, as `RelayLedger.credit` takes it. */
export interface RelayCredit {
  app: AztecAddress
  amount: bigint
  messageLeafIndex: bigint
}

/** Reads the vault's credit from an L1 receipt, and waits until its message can be consumed. */
async function creditOf(
  wallet: ObsidionWalletTest,
  app: AztecAddress,
  receipt: Awaited<ReturnType<typeof mined>>,
): Promise<RelayCredit> {
  const [credited] = parseEventLogs({
    abi: RelayVaultAbi,
    eventName: "Credited",
    logs: receipt.logs,
  })
  if (!credited) throw new Error(`no Credited event in L1 tx ${receipt.transactionHash}`)
  await waitForBridgeMessage(wallet.node, Fr.fromHexString(credited.args.messageHash))
  return { app, amount: credited.args.amount, messageLeafIndex: credited.args.messageIndex }
}

/** Deposits `amount` of AZTEC for `app` in the vault, from `relay.l1`'s account. The app's balance
 *  grows once the credit is consumed on L2. */
export async function depositRelayBalance(
  relay: Pick<RelayFixture, "l1" | "aztec" | "vault">,
  wallet: ObsidionWalletTest,
  app: AztecAddress,
  amount: bigint,
): Promise<RelayCredit> {
  const { l1, aztec, vault } = relay
  const handler = (await wallet.node.getL1ContractAddresses()).feeAssetHandlerAddress
  if (!handler) throw new Error("the test chain has no FeeAssetHandler")
  const mint = {
    address: handler.toString() as Address,
    abi: FeeAssetHandlerAbi,
    functionName: "mint",
    args: [l1.account.address],
  } as const
  const balance = () =>
    l1.readContract({
      address: aztec,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [l1.account.address],
    })
  while ((await balance()) < amount) await mined(relay, await l1.writeContract(mint))
  await mined(
    relay,
    await l1.writeContract({
      address: aztec,
      abi: erc20Abi,
      functionName: "approve",
      args: [vault, amount],
    }),
  )
  const receipt = await mined(
    relay,
    await l1.writeContract({
      address: vault,
      abi: RelayVaultAbi,
      functionName: "deposit",
      args: [app.toString(), amount],
    }),
  )
  return creditOf(wallet, app, receipt)
}

/** Sends `app`'s remainder in the vault to the ledger. Anyone can. */
export async function pushRelayRemainder(
  relay: RelayFixture,
  wallet: ObsidionWalletTest,
  app: AztecAddress,
): Promise<RelayCredit> {
  const receipt = await mined(
    relay,
    await relay.l1.writeContract({
      address: relay.vault,
      abi: RelayVaultAbi,
      functionName: "pushRemainder",
      args: [app.toString()],
    }),
  )
  return creditOf(wallet, app, receipt)
}

/** What `app` can still spend on relays, as the ledger holds it. */
export async function relayBalanceOf(relay: RelayFixture, app: AztecAddress): Promise<bigint> {
  const { result } = await relay.ledger.methods.balance_of(app).simulate({ from: app })
  return BigInt(result as bigint)
}

/** The unused part of `app`'s settled requests, which the vault holds until it is pushed. */
export function relayRemainderOf(relay: RelayFixture, app: AztecAddress): Promise<bigint> {
  return relay.l1.readContract({
    address: relay.vault,
    abi: RelayVaultAbi,
    functionName: "remainders",
    args: [app.toString()],
  })
}

/** What the executor recorded for `requestId`, or undefined while no relayer has run it. */
export async function relayReceiptOf(
  { l1, executor }: Pick<RelayFixture, "l1" | "executor">,
  requestId: Hex,
): Promise<RelayReceipt | undefined> {
  const [relayer, gasPayment] = await l1.readContract({
    address: executor,
    abi: RelayExecutorAbi,
    functionName: "receipts",
    args: [requestId],
  })
  return relayer === zeroAddress ? undefined : { relayer, gasPayment }
}

/** The AZTEC `owner` holds on L1. */
export function aztecBalanceOf(relay: RelayFixture, owner: Address): Promise<bigint> {
  return relay.l1.readContract({
    address: relay.aztec,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [owner],
  })
}

/** Whether the sweeper ran `sweep(id)`. */
export function isSwept(relay: RelayFixture, id: Hex): Promise<boolean> {
  return relay.l1.readContract({
    address: relay.sweeper,
    abi: MockSweeperAbi,
    functionName: "swept",
    args: [id],
  })
}
