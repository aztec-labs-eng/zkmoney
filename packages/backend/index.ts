import { AztecAddress, createPXEClient, Fq, Fr, type PXE } from "@aztec/aztec.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { parseUnits } from "viem"
import { writeFileSync } from "fs"
import {
  createFeeJuiceDeployer,
  WebauthnModuleContract,
  EmailRegistryService,
  getObsidionDeployerFPCWallet,
  IdentityRegistryService,
} from "@obsidion/kernel"

// run: node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./index.ts
// upload: rsync -av --exclude='.git' --exclude='node_modules' --exclude='*.log' -e "ssh -i ~/.ssh/aws_pixie" ./ ubuntu@18.143.122.241:/home/ubuntu/contract-deployer

type DEPLOYED_ADDRESS = Record<string, DeployedContractAddresses>

export type DeployedContractAddresses = {
  obsidionDeployerFPC: string
  obsidionDeployerFPCSigningKey: string
  webauthnModule: string
  tokens: {
    ETH: string
    DAI: string
    USDC: string
  }
  fpcAddress: string
  emailRegistry: string
  identityRegistry: string
}

const faucetAssets = [
  {
    name: "Ethereum",
    symbol: "ETH",
    decimals: 18,
    amount: "300",
  },
  {
    name: "Dai Stablecoin",
    symbol: "DAI",
    decimals: 18,
    amount: "100000",
  },
  {
    name: "USD Coin",
    symbol: "USDC",
    decimals: 6,
    amount: "100000",
  },
]

// const PXE_URL = "http://localhost:8080"
const PXE_URL = "https://pxe.obsidion.xyz"
const pxe = createPXEClient(PXE_URL)

// const L1_RPC_URL = "http://localhost:8545"
// const NETWORK_NAME = "sandbox"
const L1_RPC_URL = "http://34.169.23.8:8545"
const NETWORK_NAME = "devnet"

async function deployContracts(pxe: PXE, l1RpcUrl: string, networkName: string) {
  try {
    console.log("Deploying contracts...")
    const feeJuiceDeployer = await createFeeJuiceDeployer(pxe, l1RpcUrl, networkName == "devnet")

    const { obsidionDeployerFPC, obsidionDeployerFPCSigningKey } = await feeJuiceDeployer.setup()

    console.log("Deployer:", obsidionDeployerFPC.getAddress().toString())
    console.log("Deployer signing key:", obsidionDeployerFPCSigningKey)

    // Deploy the contract
    console.log("Deploying WebauthnModule...")
    const webauthnModule = await WebauthnModuleContract.deploy(obsidionDeployerFPC).send().wait()
    const webauthnModuleAddress = webauthnModule.contract.address.toString() as string
    console.log("WebauthnModule deployed at:", webauthnModuleAddress)

    console.log("Deploying tokens...")
    const tokenDeployPromises = faucetAssets.map(async (asset) => {
      console.log("Deploying token:", asset.symbol)
      const token = await TokenContract.deploy(
        obsidionDeployerFPC,
        obsidionDeployerFPC.getAddress(),
        asset.name,
        asset.symbol,
        asset.decimals,
      )
        .send()
        .wait()

      const tokenContract: TokenContract = token.contract
      const amount = parseUnits(asset.amount, asset.decimals)

      console.log(`Minting ${asset.symbol} to public...`)
      await tokenContract.methods
        .mint_to_public(obsidionDeployerFPC.getAddress(), amount)
        .send()
        .wait()

      console.log(`Minting ${asset.symbol} to private...`)
      await tokenContract.methods
        .mint_to_private(obsidionDeployerFPC.getAddress(), obsidionDeployerFPC.getAddress(), amount)
        .send()
        .wait()

      console.log(
        `${asset.symbol} Private balance:`,
        await tokenContract.methods.balance_of_private(obsidionDeployerFPC.getAddress()).simulate(),
      )
      console.log(
        `${asset.symbol} Public balance:`,
        await tokenContract.methods.balance_of_public(obsidionDeployerFPC.getAddress()).simulate(),
      )

      const key = asset.symbol
      return {
        symbol: key,
        address: token.contract.address.toString() as string,
      }
    })

    const tokenResults = await Promise.all(tokenDeployPromises)

    console.log("Tokens deployed")

    const formattedTokens = tokenResults.reduce(
      (acc, token) => {
        if (token.symbol === "ETH") acc.ETH = token.address
        else if (token.symbol === "DAI") acc.DAI = token.address
        else if (token.symbol === "USDC") acc.USDC = token.address
        return acc
      },
      { ETH: "", DAI: "", USDC: "" } as DeployedContractAddresses["tokens"],
    )

    console.log("Deploying identity registry...")
    const identityRegistry = new IdentityRegistryService(
      obsidionDeployerFPC,
      "0x1540b8a1fbdb253aaa157418d1b83b57e69ab1bd59d36ff851fca1ee4ee792fc", // devnet id
    )

    const identityRegistryContract = await identityRegistry.deployIdentityRegistry()
    const identityRegistryAddress = identityRegistryContract.address.toString()
    console.log("IdentityRegistryContract deployed at:", identityRegistryAddress)

    if (!process.env.GOOGLE_CLIENT_ID || !process.env.BACKEND_URL) {
      throw new Error("GOOGLE_CLIENT_ID or BACKEND_URL is not set")
    }

    const emailRegistryService = new EmailRegistryService(
      obsidionDeployerFPC,
      process.env.BACKEND_URL || "https://registry.obsidion.xyz/email",
      process.env.GOOGLE_CLIENT_ID,
      "0x1540b8a1fbdb253aaa157418d1b83b57e69ab1bd59d36ff851fca1ee4ee792fc", // devnet id
    )

    const emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    console.log("EmailRegistryContract deployed at:", emailRegistryContract.address.toString())

    const deployedContracts: DeployedContractAddresses = {
      obsidionDeployerFPC: obsidionDeployerFPC.getAddress().toString(),
      obsidionDeployerFPCSigningKey: obsidionDeployerFPCSigningKey,
      webauthnModule: webauthnModuleAddress,
      tokens: formattedTokens as DeployedContractAddresses["tokens"],
      fpcAddress: obsidionDeployerFPC.getAddress().toString(),
      emailRegistry: emailRegistryContract.address.toString(),
      identityRegistry: identityRegistryAddress.toString(),
    }

    const DEPLOYED_ADDRESS: DEPLOYED_ADDRESS = {
      [NETWORK_NAME]: deployedContracts,
    }

    console.log("DEPLOYED_ADDRESS:", DEPLOYED_ADDRESS)

    writeFileSync(
      "./address-registry/deployed-contracts.json",
      JSON.stringify(DEPLOYED_ADDRESS, null, 2),
    )
    console.log("Contract addresses written to deployed-contracts.json")
  } catch (error) {
    console.error("Error deploying contracts:", error)
  }
}

deployContracts(pxe, L1_RPC_URL, NETWORK_NAME)

// const obsidionDeployerFPC = await getObsidionDeployerFPCWallet(
//   pxe,
//   AztecAddress.fromString("0x17ed960b40991e00124e6ae4103ccab2f6252020bc5989acdefa3d932f3a98a0"),
//   Fq.fromString("0x178ed2a92a28e9e27df5f3cae20e9c224ab6a3fc3ceaf33668872ac5d1cef21f"),
// )
