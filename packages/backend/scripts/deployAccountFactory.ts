/**
 * Deploys an OxideAccountFactory to L1 mainnet.
 *
 * Provisioning only: it deploys and reports, and repoints nothing. The factory the wallet uses is
 * pinned as MAINNET_ACCOUNT_FACTORY, and adopting a different one is a separate deliberate change.
 *
 * A factory deployed here is not interchangeable with the pinned one. OxideAccountFactory fixes its
 * clone `implementation` as a constructor immutable, so a fresh factory carries a fresh
 * OxideAccount and derives a different account address for every bootstrap key.
 */

import { L1_CHAIN_ID } from "@obsidion/core/constants"
import {
  OxideAccountFactoryAbi,
  OxideAccountFactoryBytecode,
  deployOxideAccountFactory,
  predictAccountAddressLocally,
} from "@oxide/l1-contracts"
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  getContractAddress,
  http,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { mainnet } from "viem/chains"

// Arbitrary: the derivation check compares the factory's own answer against ours, so any address
// works. Lower-case, which is what its EIP-55 checksum is — viem rejects a mis-cased address.
const PROBE_BOOTSTRAP: Address = "0x00000000000000000000000000000000000000ff"

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

/** Emits a `key=value` line for the workflow to lift into its step summary. */
function report(key: string, value: string | number | bigint): void {
  console.log(`${key}=${value}`)
}

async function main(): Promise<void> {
  const l1RpcUrl = required("L1_RPC_URL")
  const deployer = privateKeyToAccount(required("L1_PRIVATE_KEY") as Hex)
  const dryRun = process.env.DRY_RUN !== "0"

  const publicClient = createPublicClient({ chain: mainnet, transport: http(l1RpcUrl) })

  // The RPC is the only thing that decides which chain the key signs for, so the fence reads the
  // live chain id rather than trusting the caller.
  const chainId = await publicClient.getChainId()
  if (chainId !== L1_CHAIN_ID.MAINNET) {
    throw new Error(`L1_RPC_URL serves chain ${chainId}, refusing — this script is mainnet-only`)
  }

  report("deployer", deployer.address)
  report(
    "balance",
    `${formatEther(await publicClient.getBalance({ address: deployer.address }))} ETH`,
  )

  // The factory goes out as a plain contract creation, so its address is a pure function of
  // (deployer, nonce). That makes it predictable ahead of the broadcast and recoverable after one:
  // if the RPC dies mid-receipt, this nonce still names the contract that landed. `pending` matches
  // the nonce viem sends with — against a deployer with an in-flight tx, `latest` names a different
  // address, which is the opposite of recovery.
  const nonce = await publicClient.getTransactionCount({
    address: deployer.address,
    blockTag: "pending",
  })
  report("deployerNonce", nonce)

  if (dryRun) {
    // Predictions first: they are pure computation, and estimation below fails on an underfunded
    // deployer — the case where knowing the addresses ahead of time is worth the most.
    // A prediction, not a reservation: any other transaction from this deployer moves the nonce and
    // therefore both addresses. It holds for a live run only while the nonce above still does.
    const predictedFactory = getContractAddress({ from: deployer.address, nonce: BigInt(nonce) })
    report("predictedFactory", predictedFactory)
    // The factory's constructor deploys OxideAccount as its own first creation, hence nonce 1.
    report("predictedImplementation", getContractAddress({ from: predictedFactory, nonce: 1n }))

    // Still fatal — a deployer that cannot fund the creation is the one thing a dry run must catch
    // — but reported as the funding problem it is, not as a page of estimation internals.
    try {
      report(
        "estimatedGas",
        await publicClient.estimateGas({ account: deployer, data: OxideAccountFactoryBytecode }),
      )
    } catch (error) {
      const detail = (error as Error).message.split("\n")[0]
      throw new Error(`gas estimate failed — is ${deployer.address} funded? (${detail})`)
    }
    console.log("dry run — nothing broadcast; the predictions hold only while the nonce does")
    return
  }

  const walletClient = createWalletClient({
    account: deployer,
    chain: mainnet,
    transport: http(l1RpcUrl),
  })
  const factory = await deployOxideAccountFactory(walletClient, publicClient)

  // Reported before the checks below run: once the creation lands, a failed check still leaves a
  // contract on mainnet, and the address has to survive the failure that finds it.
  report("factory", factory)
  report("block", await publicClient.getBlockNumber())

  const implementation = await publicClient.readContract({
    address: factory,
    abi: OxideAccountFactoryAbi,
    functionName: "implementation",
  })
  report("implementation", implementation)

  if (!(await publicClient.getCode({ address: factory }))) {
    throw new Error(`factory ${factory} reports no code`)
  }
  if (!(await publicClient.getCode({ address: implementation }))) {
    throw new Error(`implementation ${implementation} reports no code`)
  }

  // The wallet derives account addresses off-chain from the factory address alone; a mismatch here
  // means every client would compute an address the factory never deploys to.
  const onchain = await publicClient.readContract({
    address: factory,
    abi: OxideAccountFactoryAbi,
    functionName: "predictAccountAddress",
    args: [PROBE_BOOTSTRAP],
  })
  const local = predictAccountAddressLocally(factory, PROBE_BOOTSTRAP)
  if (onchain.toLowerCase() !== local.toLowerCase()) {
    throw new Error(
      `address derivation mismatch: factory says ${onchain}, local derivation says ${local}`,
    )
  }

  report("verified", "ok")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
