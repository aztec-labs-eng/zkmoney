import { describe, it, expect } from "vitest"
import { deployContracts } from "./index.js"
import { AccountManager, createAztecNodeClient, createPXEClient, Fr } from "@aztec/aztec.js"
import { SchnorrAccountContract, SchnorrAccountContractArtifact } from "@aztec/accounts/schnorr"
import { deriveSigningKey } from "@aztec/stdlib/keys"
import { createEthereumChain, createExtendedL1Client } from "@aztec/ethereum"
import { sepolia } from "viem/chains"
import { privateKeyToAccount } from "viem/accounts"
// pnpm test index.test.ts

// Why using test to deploy?: cuz zkpassport/utils didn't work with "node ts-node/esm...."" script
// const PXE_URL = "https://pxe.obsidion.xyz"

// aztec start --port 8081 --pxe --pxe.nodeUrl=https://full-node.alpha-testnet.aztec.network --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io
//for the pxe running for the deployment

describe("Backend", async () => {
  it.skip("should be able to deploy contracts with cli wallet", async () => {
    const PXE_URL = "http://localhost:8080"
    const pxe = createPXEClient(PXE_URL)

    // const NODE_URL = "https://registry.obsidion.xyz/node"
    const NODE_URL = "http://34.107.66.170"
    const L1_RPC_URL = "https://eth-sepolia.public.blastapi.io"
    const NETWORK_NAME = "testnet"

    const deployerWallet = await AccountManager.create(
      pxe,
      Fr.fromString(cliWallet.SecretKey),
      new SchnorrAccountContract(deriveSigningKey(Fr.fromString(cliWallet.SecretKey))),
      Fr.fromString(cliWallet.Salt),
    )
    console.log("deployerWallet Address: ", deployerWallet.getAddress().toString())
    await pxe.registerAccount(
      Fr.fromString(cliWallet.SecretKey),
      Fr.fromString(cliWallet.PartialAddress),
    )
    const node = createAztecNodeClient(NODE_URL)
    const contract = await node.getContract((await deployerWallet.getWallet()).getAddress())
    if (!contract) {
      throw new Error("Contract not found")
    }
    await pxe.registerContract({ instance: contract, artifact: SchnorrAccountContractArtifact })
    await pxe.registerAccount(
      Fr.fromString(cliWallet.SecretKey),
      Fr.fromString(cliWallet.PartialAddress),
    )

    const privateKey = process.env.L1_PRIVATE_KEY
    if (!privateKey) {
      throw new Error("L1_PRIVATE_KEY is not set")
    }
    const account = privateKeyToAccount(`0x${privateKey}`)

    const l1Clients = createExtendedL1Client(
      [L1_RPC_URL],
      account,
      createEthereumChain([L1_RPC_URL], sepolia.id).chainInfo,
    )

    await deployContracts(
      pxe,
      node,
      NODE_URL,
      L1_RPC_URL,
      NETWORK_NAME,
      await deployerWallet.getWallet(),
      l1Clients,
    )
  })
})

it("should be able to deploy contracts on testnet", async () => {
  const PXE_URL = "http://localhost:8081"
  const pxe = createPXEClient(PXE_URL)
  const NODE_URL = "https://full-node.alpha-testnet.aztec.network/"
  const node = createAztecNodeClient(NODE_URL)
  const L1_RPC_URL = "https://eth-sepolia.public.blastapi.io"
  const NETWORK_NAME = "testnet"

  const privateKey = process.env.L1_PRIVATE_KEY
  if (!privateKey) {
    throw new Error("L1_PRIVATE_KEY is not set")
  }

  const account = privateKeyToAccount(`0x${privateKey}`)

  const l1Clients = createExtendedL1Client(
    [L1_RPC_URL],
    account,
    createEthereumChain([L1_RPC_URL], sepolia.id).chainInfo,
  )

  await deployContracts(pxe, node, NODE_URL, L1_RPC_URL, NETWORK_NAME, undefined, l1Clients)
})

it.skip("should be able to deploy contracts on remote sandbox", async () => {
  const PXE_URL = "https://pxe.obsidion.xyz/sandbox"
  const pxe = createPXEClient(PXE_URL)

  const NODE_URL = "https://pxe.obsidion.xyz/sandbox"
  const node = createAztecNodeClient(NODE_URL)
  const L1_RPC_URL = "https://pxe.obsidion.xyz/sandbox-l1"
  const NETWORK_NAME = "obsidion_devnet"
  await deployContracts(pxe, node, NODE_URL, L1_RPC_URL, NETWORK_NAME)
})

it.skip("should be able to deploy contracts on local sandbox", async () => {
  const PXE_URL = "http://localhost:8080"
  const pxe = createPXEClient(PXE_URL)
  const NODE_URL = "http://localhost:8080"
  const node = createAztecNodeClient(NODE_URL)
  const L1_RPC_URL = "http://localhost:8545"
  const NETWORK_NAME = "sandbox"
  await deployContracts(pxe, node, NODE_URL, L1_RPC_URL, NETWORK_NAME)
})

const cliWallet = {
  Address: "0x06b546bd7f135c838cbe17e04acb0bcce291f6f39300f8bf5cbed6922ca372c5",
  PublicKey:
    "0x1b60854a3f8b3f47aacc4b1fff358e1103afdb63c3b9f6e84947e0c9e1ad11191ee47b302df3f70d963958bef7ad56cf4aabf127c0acad87ab64063c075ebfe92ec4346fc1b9f156212eadd3ec59e1183e29df1fac650fe524eb191ae40889f128d4fe9c5e607a8d801166ef048a0295935129c2ad60a5decfeeedd332eaa32613409513d43445a913b4bfef733a9fe657450c2f7bbcfb42832d2e69ea1f03c22010f43f26bc659879a32c43a33f48862bd2c0e7f99b8991f06d055fd35ffd1101ea11fb6a2e448b1ef8b4b0947fbdcd420e1342c13d1f983e97b115131eaccc0361e1a8bf5ad09d7499dc4dffb1d16c2b8869bb97906484bafc798d16b2b028",
  SecretKey: "0x29bcc43d231d51de0c91c2e94223d3ae85eaacbe114996b2fa8794b41d2e1e8e",
  PartialAddress: "0x223ba0eb6271948b50a1c596c649cdba7ca5e803105a34051f3aa18010e9dac7",
  Salt: "0x0000000000000000000000000000000000000000000000000000000000000000",
  InitHash: "0x283a09ca271c0f61d257dbca9dbb86f5406ff044565e523730249ad565df94c5",
  Deployer: "0x0000000000000000000000000000000000000000000000000000000000000000",
}
