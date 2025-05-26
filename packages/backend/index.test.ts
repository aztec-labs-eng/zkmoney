import { describe, it } from "vitest"
import { deployContracts } from "./index.js"
import { AccountManager, createAztecNodeClient, createPXEClient, Fr } from "@aztec/aztec.js"
import { SchnorrAccountContract, SchnorrAccountContractArtifact } from "@aztec/accounts/schnorr"
import { deriveSigningKey } from "@aztec/stdlib/keys"
import { createEthereumChain, createL1Clients } from "@aztec/ethereum"
import { sepolia } from "viem/chains"
import { ObsidionDeployerFPCContract } from "@obsidion/kernel"
// pnpm test index.test.ts

// Why using test to deploy?: cuz zkpassport/utils didn't work with "node ts-node/esm...."" script
// const PXE_URL = "https://pxe.obsidion.xyz"

describe("Backend", async () => {
  it("should be able to deploy contracts with cli wallet", async () => {
    const PXE_URL = "http://localhost:8080"
    const pxe = createPXEClient(PXE_URL)

    // const NODE_URL = "https://registry.obsidion.xyz/node"
    const NODE_URL = "https://full-node.alpha-testnet.aztec.network"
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

    const l1Clients = createL1Clients(
      [L1_RPC_URL],
      privateKey,
      createEthereumChain([L1_RPC_URL], sepolia.id).chainInfo,
    )

    await deployContracts(
      pxe,
      NODE_URL,
      L1_RPC_URL,
      NETWORK_NAME,
      await deployerWallet.getWallet(),
      l1Clients,
    )
  })
})

it.skip("should be able to deploy contracts on testnet", async () => {
  const PXE_URL = "http://localhost:8080"
  const pxe = createPXEClient(PXE_URL)

  // const NODE_URL = "https://registry.obsidion.xyz/node"
  const NODE_URL = "http://34.107.66.170"
  const L1_RPC_URL = "https://eth-sepolia.public.blastapi.io"
  const NETWORK_NAME = "testnet"

  const privateKey = process.env.L1_PRIVATE_KEY
  if (!privateKey) {
    throw new Error("L1_PRIVATE_KEY is not set")
  }

  const l1Clients = createL1Clients(
    [L1_RPC_URL],
    privateKey,
    createEthereumChain([L1_RPC_URL], sepolia.id).chainInfo,
  )

  await deployContracts(pxe, NODE_URL, L1_RPC_URL, NETWORK_NAME)
})

it.skip("should be able to deploy contracts on remote sandbox", async () => {
  const PXE_URL = "https://pxe.obsidion.xyz/sandbox"
  const pxe = createPXEClient(PXE_URL)

  const NODE_URL = "https://pxe.obsidion.xyz/sandbox"
  const L1_RPC_URL = "https://pxe.obsidion.xyz/sandbox-l1"
  const NETWORK_NAME = "obsidion_devnet"
  await deployContracts(pxe, NODE_URL, L1_RPC_URL, NETWORK_NAME)
})

it("gen artifact hash", async () => {
  const contracts = [
    ObsidionDeployerFPCContract.artifact,
    WebauthnModuleContract.artifact,
    DevModuleContract.artifact,
    TokenContract.artifact,
    EmailRegistryService.artifact,
    IdentityRegistryService.artifact,
    ObsidionDeployerFPCContract.artifact,
  ]
  console.log("artifactHash: ", artifactHash)
})

const cliWallet = {
  Address: "0x04ceb26e9d2539afd6d3bea99150623678beb6cd640afbe0f5b937ee645a6c5f",
  PublicKey:
    "0x046c986636a81964293d781986a66b397c89a79554eed3a1f52231919f0707db2c50bb0fef30c8bad3a1ce9493e9e79e8a5c64992789e363076e3482bc023dca28b31a2008274b2d19fa0616ff65591a6e00acb2158691d22f0854f73dcff1b10d171c69550ae096c7585f5625e92222c04fbfc42c06598247988ae9aa9841d5025bc7d80e15d00e62064fed35a50d33172d4aa1d052671147800051877ea565178fb34f7b8df3ffc866c17ccdf65ed990b865a8beae65cc780358765cca49d11f93682561955ec172183b1f3444a04dd0a7d28c4148a2891dc77f8964ad1df22862bc17fbb0a2437f2eb7fee2cb48385bd68d2f3023e5635d830b4d99baccc8",
  SecretKey: "0x0bc43b79cdd5ca07588958af2ee0f936b72421588ddc002b92e47e0f89b4d376",
  PartialAddress: "0x2e04fe706ce36116f31e7a19ea29a4c64b034387b90f1518afa344ac30cc5314",
  Salt: "0x0000000000000000000000000000000000000000000000000000000000000000",
  InitHash: "0x16623adce1764d521abf1342162b2b508019043b7625344e7e422e5dc18c674d",
  Deployer: "0x0000000000000000000000000000000000000000000000000000000000000000",
}
