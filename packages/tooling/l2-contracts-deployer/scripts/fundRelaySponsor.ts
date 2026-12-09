#!/usr/bin/env tsx
/**
 * Funds a RelaySponsor: deposits AZTEC for it in the L1 RelayVault, then credits it on the L2 RelayLedger.
 *
 * Usage:
 *   pnpm fund:relay-sponsor --network testnet --sponsor 0x... --ledger 0x... --vault 0x... --amount 400 \
 *     --sponsoredFpcAddress 0x...
 *
 * Required:
 *   --sponsor <address>            The L2 RelaySponsor: the ledger's `app`
 *   --ledger <address>             The L2 RelayLedger (or RELAY_LEDGER)
 *   --vault <address>              The L1 RelayVault (or RELAY_VAULT)
 *   --sponsoredFpcAddress <addr>   Aztec's Sponsored FPC, which pays the credit tx (not on sandbox)
 *
 * Optional:
 *   --amount <number>              Whole AZTEC to deposit (default: 400)
 *   --network <network>            sandbox or testnet (default: testnet); mainnet needs --allow-mainnet
 *   --l1RpcUrl <url>               L1 RPC URL (or L1_RPC_URL)
 *   --creditOnly <json>            A deposit that an earlier run printed: sends no L1 transaction
 *   --allow-mainnet                Act on L1 chain 1
 *
 * Environment Variables:
 *   ADMIN_SECRET_KEY               The account that sends the L2 credit. Any account can.
 *   L1_PRIVATE_KEY                 The L1 account that holds the AZTEC. Off mainnet the script mints from the
 *                                  fee-asset faucet when the balance is short.
 */
import { parseArgs } from "node:util"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import {
  AZTEC_NODE_API_KEY,
  AZTEC_NODE_URL,
  L1_CHAIN_ID,
  L1_RPC_URL,
  Network,
  RelayLedgerContract,
  TESTNET_V6_NODE_URL,
  createNode,
  getRelayLedgerArtifact,
} from "@obsidion/sdk"
import { ObsidionWalletBackend, getDeployAdminAccount } from "@obsidion/sdk/backend"
import { requireNonZeroL1Address, requireNonZeroL2Address } from "@obsidion/core/oxide"
import dotenv from "dotenv"
import { FPCDeployer } from "../src/fpc/FPCDeployer.js"
import { FeeJuiceBridgeHandler } from "../src/fpc/FeeJuiceBridgeHandler.js"
import {
  assertFundableChain,
  aztecAmount,
  depositForSponsor,
  parseRelayDeposit,
  relayVaultFundingAbi,
  type DepositClient,
} from "../src/relay/fundRelaySponsor.js"
dotenv.config()

const { values } = parseArgs({
  options: {
    "sponsor": { type: "string" },
    "ledger": { type: "string" },
    "vault": { type: "string" },
    "amount": { type: "string", default: "400" },
    "network": { type: "string", short: "n", default: Network.TESTNET },
    "l1RpcUrl": { type: "string" },
    "sponsoredFpcAddress": { type: "string" },
    "creditOnly": { type: "string" },
    "allow-mainnet": { type: "boolean", default: false },
  },
  strict: true,
  allowPositionals: false,
})

const required = (value: string | undefined, name: string): string => {
  if (!value) throw new Error(`${name} is required`)
  return value
}

async function main() {
  const network = values.network as Network
  const allowMainnet = values["allow-mainnet"]!
  const isSandbox = network === Network.SANDBOX
  const isMainnet = network === Network.MAINNET
  const l1ChainId = isSandbox
    ? L1_CHAIN_ID.LOCAL
    : isMainnet
    ? L1_CHAIN_ID.MAINNET
    : L1_CHAIN_ID.SEPOLIA
  assertFundableChain(l1ChainId, allowMainnet)

  const sponsor = requireNonZeroL2Address(values.sponsor, "--sponsor")
  const ledger = requireNonZeroL2Address(values.ledger ?? process.env.RELAY_LEDGER, "--ledger")
  const vault = requireNonZeroL1Address(values.vault ?? process.env.RELAY_VAULT, "--vault")
  const amount = aztecAmount(values.amount)
  const adminSecret = Fr.fromString(required(process.env.ADMIN_SECRET_KEY, "ADMIN_SECRET_KEY"))
  if (!isSandbox && !values.sponsoredFpcAddress) {
    throw new Error("--sponsoredFpcAddress is required: it pays the credit tx")
  }

  const nodeUrl = isSandbox
    ? AZTEC_NODE_URL
    : isMainnet
    ? required(process.env.NODE_URL_MAINNET, "NODE_URL_MAINNET")
    : process.env.NODE_URL_TESTNET || TESTNET_V6_NODE_URL
  const l1RpcUrl =
    values.l1RpcUrl ||
    process.env.L1_RPC_URL ||
    (isSandbox
      ? L1_RPC_URL.LOCAL
      : isMainnet
      ? required(process.env.L1_RPC_URL_MAINNET, "L1_RPC_URL_MAINNET")
      : process.env.L1_RPC_URL_TESTNET || L1_RPC_URL.SEPOLIA)

  const node = createNode(nodeUrl, AZTEC_NODE_API_KEY)
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled: !isSandbox })
  const admin = (await getDeployAdminAccount(wallet, adminSecret)).getAddress()
  console.log(
    `Sponsor ${sponsor}\nLedger  ${ledger}\nVault   ${vault}\nSender  ${admin.toString()}`,
  )

  let deposit
  if (values.creditOnly) {
    deposit = parseRelayDeposit(values.creditOnly)
  } else {
    const rawKey = required(process.env.L1_PRIVATE_KEY, "L1_PRIVATE_KEY")
    const l1Client = FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(
      (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`,
      l1RpcUrl,
      l1ChainId,
    )
    // The chain the RPC serves decides, not the --network flag.
    assertFundableChain(await l1Client.getChainId(), allowMainnet)
    const token = await l1Client.readContract({
      address: vault as `0x${string}`,
      abi: relayVaultFundingAbi,
      functionName: "AZTEC",
    })
    const { feeJuiceAddress } = (await node.getNodeInfo()).l1ContractAddresses
    const bridge = new FeeJuiceBridgeHandler(wallet, l1Client, l1RpcUrl, l1ChainId)
    // Only a testnet's fee asset has a faucet, and only when the vault holds that asset.
    if (!isMainnet && BigInt(feeJuiceAddress.toString()) === BigInt(token)) {
      for (let balance = await bridge.getL1Balance(); balance < amount; ) {
        console.log(`L1 balance ${balance} is below ${amount}: minting from the faucet`)
        await bridge.mintOnL1()
        const minted = await bridge.getL1Balance()
        if (minted <= balance) throw new Error("the faucet minted nothing")
        balance = minted
      }
    }
    deposit = await depositForSponsor(l1Client as unknown as DepositClient, {
      vault,
      ledger,
      sponsor,
      amount,
    })
    console.log(
      `Deposited. If the credit fails, rerun with:\n  --creditOnly '${JSON.stringify(deposit)}'`,
    )
  }

  const messageHash = Fr.fromHexString(deposit.messageHash)
  while (
    (await node.getL1ToL2MessageIndex(messageHash)) === undefined ||
    !(await isL1ToL2MessageReady(node, messageHash))
  ) {
    console.log(`Credit message not ready at L2 block ${await node.getBlockNumber()}; waiting 15s`)
    await new Promise((resolve) => setTimeout(resolve, 15_000))
  }

  const ledgerAddress = AztecAddress.fromStringUnsafe(ledger)
  const instance = await node.getContract(ledgerAddress)
  if (!instance) throw new Error(`the node has no contract at ledger ${ledger}`)
  const artifact = await getRelayLedgerArtifact()
  await wallet.pxe.registerContractClass(artifact)
  await wallet.pxe.registerContract(instance)
  const paymentMethod = await new FPCDeployer(wallet).registerAndGetExistingSponsoredFPC(
    isSandbox ? undefined : values.sponsoredFpcAddress,
  )
  const gasSettings = GasSettings.fallback({
    maxFeesPerGas: await node.getCurrentMinFees(),
    gasLimits: Gas.from((await node.getNodeInfo()).txsLimits.gas),
  })
  const contract = RelayLedgerContract.at(ledgerAddress, artifact, wallet)
  const sponsorAddress = AztecAddress.fromStringUnsafe(sponsor)
  const { receipt } = await contract.methods
    .credit(sponsorAddress, BigInt(deposit.amount), BigInt(deposit.messageIndex))
    .send({ from: admin, fee: { paymentMethod, gasSettings } })
  console.log(`Credited on L2: ${receipt.txHash.toString()}`)
  const { result } = await contract.methods.balance_of(sponsorAddress).simulate({ from: admin })
  console.log(`RelayLedger.balance_of(sponsor): ${result.toString()}`)
}

main().catch((error) => {
  console.error("Funding failed:", error instanceof Error ? error.message : error)
  process.exit(1)
})
