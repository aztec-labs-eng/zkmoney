import { describe, it } from "vitest"
import { deployContracts } from "./index.js"
import { SchnorrAccountContract, SchnorrAccountContractArtifact } from "@aztec/accounts/schnorr"
import { deriveSigningKey } from "@aztec/stdlib/keys"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { sepolia } from "viem/chains"
import { privateKeyToAccount } from "viem/accounts"
import dotenv from "dotenv"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { DEFAULT_CONTRACTS, ObsidionWallet } from "@obsidion/sdk"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { Fr } from "@aztec/foundation/curves/bn254"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
dotenv.config()

// pnpm test index.test.ts

// aztec start --pxe  --port 8081 --pxe.nodeUrl=https://next.devnet.aztec-labs.com --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io --rollup-version 1714840162
// for the pxe running for the deployment

const NODE_URL = "https://next.devnet.aztec-labs.com"
const L1_RPC_URL = process.env.L1_RPC_URL || "https://ethereum-sepolia.gateway.tatum.io"
const NETWORK_NAME = "testnet"

describe("Backend", async () => {
  it("should be able to deploy contracts on testnet", async () => {
    const node = createAztecNodeClient(NODE_URL)
    const obsidionWallet = await ObsidionWallet.create(node, {
      proverEnabled: true,
    })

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

    await deployContracts(obsidionWallet, L1_RPC_URL, NETWORK_NAME, "0.6.0", "0.6.0", {
      l1Clients,
      uploadArtifacts: false,
      onlyUploadArtifacts: false,
      includes: [
        // DEFAULT_CONTRACTS.obsidionDeployerFPC,
        // DEFAULT_CONTRACTS.webauthnModule,
        // DEFAULT_CONTRACTS.devModule,
        // DEFAULT_CONTRACTS.identityRegistry,
        // DEFAULT_CONTRACTS.emailRegistry,
        // DEFAULT_CONTRACTS.sendToEmail,
        // DEFAULT_CONTRACTS.obsidionAccount,
      ],
      deployLocalTokens: true,
      // tokenAddresses: {
      //   WETH: "0x2925b0b7212440baaace46ab05821ed589fad263fb5ff2243dd65eaaab84ab34",
      //   DAI: "0x264f3d1dbe34e6428d5e958bb379bd290548ece1a2cd0a419127f4d9a16d2917",
      //   USDC: "0x1d298948a788dee4992efad5300fc9520da043d0f18e925a2e8fc2bf7b83ee99",
      //   tokenDripper: "0x1dd712303e81139c9ad77f15cd3a88a87946c5f821b78350bb9238122d9fe997",
      // },
    })
  })

  it.skip("should be able to deploy contracts with cli wallet", async () => {
    const node = createAztecNodeClient(NODE_URL)
    const obsidionWallet = await ObsidionWallet.create(node, {
      proverEnabled: true,
    })

    const deployerWallet = await AccountManager.create(
      obsidionWallet,
      Fr.fromString(cliWallet.SecretKey),
      new SchnorrAccountContract(deriveSigningKey(Fr.fromString(cliWallet.SecretKey))),
      Fr.fromString(cliWallet.Salt),
    )
    console.log("deployerWallet Address: ", deployerWallet.address.toString())
    await obsidionWallet.pxe.registerAccount(
      Fr.fromString(cliWallet.SecretKey),
      Fr.fromString(cliWallet.PartialAddress),
    )

    const contract = await node.getContract(AztecAddress.fromString(cliWallet.Address))
    if (!contract) {
      throw new Error("Contract not found")
    }
    await obsidionWallet.pxe.registerContract({
      instance: contract,
      artifact: SchnorrAccountContractArtifact,
    })
    await obsidionWallet.pxe.registerAccount(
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

    await deployContracts(obsidionWallet, L1_RPC_URL, NETWORK_NAME, "0.1.0", "0.2.0", {
      deployerOfDeployerFPC: await deployerWallet.getAccount(),
      l1Clients,
      uploadArtifacts: true,
      includes: [
        "obsidionAccount",
        "emailRegistry",
        "identityRegistry",
        "webauthnModule",
        "devModule",
      ],
      tokenAddresses: {
        WETH: "0x2925b0b7212440baaace46ab05821ed589fad263fb5ff2243dd65eaaab84ab34",
        DAI: "0x264f3d1dbe34e6428d5e958bb379bd290548ece1a2cd0a419127f4d9a16d2917",
        USDC: "0x1d298948a788dee4992efad5300fc9520da043d0f18e925a2e8fc2bf7b83ee99",
        tokenDripper: "0x1dd712303e81139c9ad77f15cd3a88a87946c5f821b78350bb9238122d9fe997",
      },
    })
  })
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
