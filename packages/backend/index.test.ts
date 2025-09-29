import { describe, it } from "vitest"
import { deployContracts } from "./index.js"
import {
  AccountManager,
  AztecAddress,
  createAztecNodeClient,
  createPXEClient,
  Fr,
  makeFetch,
} from "@aztec/aztec.js"
import { SchnorrAccountContract, SchnorrAccountContractArtifact } from "@aztec/accounts/schnorr"
import { deriveSigningKey } from "@aztec/stdlib/keys"
import { createEthereumChain, createExtendedL1Client } from "@aztec/ethereum"
import { sepolia } from "viem/chains"
import { privateKeyToAccount } from "viem/accounts"
import dotenv from "dotenv"
dotenv.config()

// pnpm test index.test.ts

// VERSION=2.0.3 aztec start --port 8081 --pxe --pxe.nodeUrl=https://aztec-testnet-fullnode.zkv.xyz --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io --rollup-version 1714840162
// for the pxe running for the deployment

const PXE_URL = "http://localhost:8081"
const NODE_URL = "https://aztec-testnet-fullnode.zkv.xyz"
const L1_RPC_URL = "https://eth-sepolia.public.blastapi.io"
const NETWORK_NAME = "testnet"

describe("Backend", async () => {
  it("should be able to deploy contracts on testnet", async () => {
    const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)
    const pxe = createPXEClient(PXE_URL)
    const node = createAztecNodeClient(NODE_URL, {}, fetch)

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

    await deployContracts(pxe, node, L1_RPC_URL, NETWORK_NAME, "0.3.0", "0.3.0", {
      l1Clients,
      uploadArtifacts: true,
      onlyUploadArtifacts: true,
      includes: [
        // "obsidionDeployerFPC",
        // "webauthnModule",
        // "devModule",
        // "identityRegistry",
        // "emailRegistry",
        // "obsidionAccount",
        // "accountEscrow",
      ],
      // deployLocalTokens: true,
      tokenAddresses: {
        WETH: "0x26d6674f54a2514526b930b00b1b9ad56435d77508fd7374c190dc509fe7c8a9",
        DAI: "0x17747692669ed10664fbcc8fa2b42abdb316a68faa26847880e660e7fc8fa1bc",
        USDC: "0x2bedb585a75c905640ba2233865e0f3c9cb92375c2851920ba03834587debeb5",
        tokenDripper: "0x0c8912beccec01f90f1aba1fc04c8021acfc57bb311d12f06f155fcf2b6376c6",
      },
    })
  })

  it.skip("should be able to deploy contracts with cli wallet", async () => {
    const pxe = createPXEClient(PXE_URL)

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

    const contract = await node.getContract(AztecAddress.fromString(cliWallet.Address))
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

    await deployContracts(pxe, node, L1_RPC_URL, NETWORK_NAME, "0.1.0", "0.2.0", {
      deployerOfDeployerFPC: await deployerWallet.getWallet(),
      l1Clients,
      uploadArtifacts: true,
      includes: [
        "obsidionAccount",
        "emailRegistry",
        "identityRegistry",
        "accountEscrow",
        "webauthnModule",
        "devModule",
      ],
      tokenAddresses: {
        WETH: "0x24055f7c76f7ffe12080e127a31ee44db6db733e458d3c3812dce620099520c2",
        DAI: "0x0e681c896f114ed3c8e31eca23b5741b8f1c48895e636b916daee0ce4f18deb2",
        USDC: "0x0d08d064f85c5aeee7e6792d863ad6fbf4c4eae99c3d2fa784c02fbebd02dc5d",
        tokenDripper: "0x0515cc4e5f58ebff5566873d125cd7d054976b07af1cdbb93c3217e27f7c324b",
      },
    })
  })
})

it.skip("should be able to deploy contracts on local sandbox", async () => {
  const PXE_URL = "http://localhost:8080"
  const pxe = createPXEClient(PXE_URL)
  const NODE_URL = "http://localhost:8080"
  const node = createAztecNodeClient(NODE_URL)
  const L1_RPC_URL = "http://localhost:8545"
  const NETWORK_NAME = "sandbox"
  await deployContracts(pxe, node, L1_RPC_URL, NETWORK_NAME, "0.1.0", "0.2.0")
})

const cliWallet = {
  Address: "0x25ec44e96f71c70cab00daf06bd09d9b6e8ad3491566b6b77e2f68ca1b219155",
  PublicKey:
    "0x0c569375f026072b5d37db6ddbedb5d3e37e666b2e87ae29edc8b38535e8c0c01956d4550e33b21a1431a92cea7a1612933591fcb38b40f63e9fffb7f575536f1970e399864c957e0bb9b694f25cbd2ac10ca9aed9d73426ee5e5aad1cdcad71170556700555a5bc0194e5888da67db3f48c04c64c7ad91646d558df02e8481a1b9a4bf9b58a67ca0f8596a33cf53f0a483424632682b0c44c16d1f319e7dc17166db3925bd2c342a30853a26c6b00c6a03f3aefcd873cc4c5fffa9d0a26273a0ce0ffe72ba034f75f3b2363b83de4ee35c3255c138c463927143b465dddd47e0a5eabef532e86db3ec81beb9cc5f78cb84fc11c5e1b29c75b2a3869af4155ee",
  SecretKey: "0x10190618caf0ea9688773bd8f3d497cf20c09793f57b495f00ab1fa963d083fc",
  PartialAddress: "0x1fe50c4e6a58ac615947bef2892f9a519416edbb94fa60acc7b1cbdcb3391e2e",
  Salt: "0x0000000000000000000000000000000000000000000000000000000000000000",
  InitHash: "0x2f71e9e275ba88e567dcad2fe4380656f2d3c798b0b0a5eda8d4a53e3415a1a4",
  Deployer: "0x0000000000000000000000000000000000000000000000000000000000000000",
}
