import { createPXEClient, type PXE, AztecAddress, GrumpkinScalar, Fq } from "@aztec/aztec.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { parseUnits } from "viem"
import { readFileSync, writeFileSync } from "fs"
import {
  WebauthnModuleContract,
  EmailRegistryService,
  getObsidionDeployerFPCWallet,
  DevModuleContract,
  IdentityRegistryService,
  createFeeJuiceDeployer,
} from "@obsidion/kernel"
import dotenv from "dotenv"
dotenv.config()

// run: node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./index.ts

type DEPLOYED_ADDRESS = Record<string, DeployedContractAddresses>

type DeployedContractAddresses = {
  obsidionDeployerFPC: string
  obsidionDeployerFPCSigningKey: string
  webauthnModule: string
  devModule: string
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
  // {
  //   name: "Dai Stablecoin",
  //   symbol: "DAI",
  //   decimals: 18,
  //   amount: "100000",
  // },
  // {
  //   name: "USD Coin",
  //   symbol: "USDC",
  //   decimals: 6,
  //   amount: "100000",
  // },
]

// const PXE_URL = "http://localhost:8081"
// const PXE_URL = "http://localhost:8080"
const PXE_URL = "https://pxe.obsidion.xyz"
const pxe = createPXEClient(PXE_URL)

// const L1_RPC_URL = "http://localhost:8545"
// const NETWORK_NAME = "sandbox"
const L1_RPC_URL = "http://34.169.72.63:8545"
const NETWORK_NAME = "devnet"

export async function deployContracts(pxe: PXE, l1RpcUrl: string, networkName: string) {
  const pxeInfo = await pxe.getPXEInfo()
  console.log("PXE info:", pxeInfo)

  const nodeInfo = await pxe.getNodeInfo()
  console.log("Node info:", nodeInfo)

  try {
    console.log("Deploying contracts...")
    const feeJuiceDeployer = await createFeeJuiceDeployer(pxe, l1RpcUrl, networkName == "devnet")

    // const { obsidionDeployerFPC, obsidionDeployerFPCSigningKey } = await feeJuiceDeployer.setup()

    // console.log("Deployer:", obsidionDeployerFPC.getAddress().toString())
    // console.log("Deployer signing key:", obsidionDeployerFPCSigningKey)
    const obsidionDeployerFPC = await getObsidionDeployerFPCWallet(
      pxe,
      AztecAddress.fromString("0x2bdcd39a49b0659173c1425bb55d9b367ca26e4b750833191dc7424a838c882a"),
      Fq.fromString("0x254fdcc608caf619f81d599d0ae9009c70a7127de11b23a5d32766ce1cafd23d"),
    )

    // Deploy the contract
    // console.log("Deploying WebauthnModule...")
    // const webauthnModule = await WebauthnModuleContract.deploy(obsidionDeployerFPC).send().wait()
    // const webauthnModuleAddress = webauthnModule.contract.address.toString() as string
    // console.log("WebauthnModule deployed at:", webauthnModuleAddress)

    // console.log("Deploying DevModule...")
    // const devModule = await DevModuleContract.deploy(obsidionDeployerFPC).send().wait()
    // const devModuleAddress = devModule.contract.address.toString() as string
    // console.log("DevModule deployed at:", devModuleAddress)

    console.log("Deploying tokens...")
    const tokenDeployPromises = faucetAssets.map(async (asset) => {
      console.log("Deploying token:", asset.symbol)
      // const token = await TokenContract.deploy(
      //   obsidionDeployerFPC,
      //   obsidionDeployerFPC.getAddress(),
      //   asset.name,
      //   asset.symbol,
      //   asset.decimals,
      // )
      //   .send()
      //   .wait()

      // console.log("token address: ", token.contract.address.toString())

      // const tokenContract: TokenContract = token.contract
      // const amount = parseUnits(asset.amount, asset.decimals)
      // console.log("amount: ", amount)

      console.log(`Minting ${asset.symbol} to public...`)
      // await tokenContract.methods
      //   .mint_to_public(obsidionDeployerFPC.getAddress(), amount)
      //   .send()
      //   .wait()

      // console.log(`Minting ${asset.symbol} to private...`)
      // await tokenContract.methods
      //   .mint_to_private(obsidionDeployerFPC.getAddress(), obsidionDeployerFPC.getAddress(), amount)
      //   .send()
      //   .wait()

      // console.log(
      //   `${asset.symbol} Private balance:`,
      //   await tokenContract.methods.balance_of_private(obsidionDeployerFPC.getAddress()).simulate(),
      // )
      // console.log(
      //   `${asset.symbol} Public balance:`,
      //   await tokenContract.methods.balance_of_public(obsidionDeployerFPC.getAddress()).simulate(),
      // )

      const tokenContract = await TokenContract.at(
        AztecAddress.fromString(
          "0x1f15c0c240a3c26f942769fbbfc2833cdf28f63de199125a21a244ad23158bba",
        ),
        obsidionDeployerFPC,
      )

      console.log("----test-----")
      const recipient = await getObsidionDeployerFPCWallet(
        pxe,
        AztecAddress.fromString(
          "0x1603859132c00f04ead1cff754f276c8376f6260ca0e73936462b28321e30279",
        ),
        Fq.fromString("0x06662e66a89dbe179d815e6112b5f24db458abac699c084828384c7611d25fd8"),
      )

      // console.log(
      //   `${asset.symbol} Private balance before:`,
      //   await tokenContract.methods.balance_of_private(recipient.getAddress()).simulate(),
      // )

      // const tx = await tokenContract.methods
      //   .transfer_in_private(obsidionDeployerFPC.getAddress(), recipient.getAddress(), 1e18, 0)
      //   .send()
      //   .wait()

      // console.log("tx status: ", tx.status)
      // console.log("tx hash: ", tx.txHash.toString())

      // console.log(
      //   `${asset.symbol} Private balance after:`,
      //   await tokenContract.methods.balance_of_private(recipient.getAddress()).simulate(),
      // )
      console.log(
        `${asset.symbol} Private balance before:`,
        await tokenContract.methods.balance_of_private(tokenContract.address).simulate(),
      )

      const tx = await tokenContract.methods
        .transfer_in_private(obsidionDeployerFPC.getAddress(), tokenContract.address, 1e18, 0)
        .send()
        .wait()

      console.log("tx status: ", tx.status)
      console.log("tx hash: ", tx.txHash.toString())

      console.log(
        `${asset.symbol} Private balance after:`,
        await tokenContract.methods.balance_of_private(tokenContract.address).simulate(),
      )

      const key = asset.symbol
      return {
        symbol: key,
        // address: token.contract.address.toString() as string,
        address: tokenContract.address.toString(),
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

    // const obsidionDeployerFPC = await getObsidionDeployerFPC(pxe)
    // console.log("Deploying identity registry...")
    // const identityRegistry = new IdentityRegistryService(obsidionDeployerFPC)

    // const identityRegistryContract = await identityRegistry.deployIdentityRegistry()
    // const identityRegistryAddress = identityRegistryContract.address.toString()
    // console.log("IdentityRegistryContract deployed at:", identityRegistryAddress)

    // if (!process.env.GOOGLE_CLIENT_ID || !process.env.BACKEND_URL) {
    //   throw new Error("GOOGLE_CLIENT_ID or BACKEND_URL is not set")
    // }

    // const networkId = (await (await pxe.getBlock(1))?.hash())?.toString() || ""
    // console.log("Network ID:", networkId)

    // const emailRegistryService = new EmailRegistryService(
    //   obsidionDeployerFPC,
    //   process.env.BACKEND_URL || "https://registry.obsidion.xyz/email",
    //   process.env.GOOGLE_CLIENT_ID,
    //   networkId,
    // )

    // const emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    // console.log("EmailRegistryContract deployed at:", emailRegistryContract.address.toString())

    // const deployedContracts: DeployedContractAddresses = {
    //   obsidionDeployerFPC: obsidionDeployerFPC.getAddress().toString(),
    //   obsidionDeployerFPCSigningKey: obsidionDeployerFPCSigningKey,
    //   webauthnModule: webauthnModuleAddress,
    //   devModule: devModuleAddress,
    //   tokens: formattedTokens as DeployedContractAddresses["tokens"],
    //   fpcAddress: obsidionDeployerFPC.getAddress().toString(),
    //   emailRegistry: emailRegistryContract.address.toString(),
    //   identityRegistry: identityRegistryAddress.toString(),
    // }

    // const DEPLOYED_ADDRESS: DEPLOYED_ADDRESS = {
    //   [NETWORK_NAME + "_(browser_pxe)"]: deployedContracts,
    // }

    // console.log("DEPLOYED_ADDRESS:", DEPLOYED_ADDRESS)

    // writeFileSync(
    //   "./address-registry/deployed-contracts.json",
    //   JSON.stringify(DEPLOYED_ADDRESS, null, 2),
    // )
    console.log("Contract addresses written to deployed-contracts.json")
  } catch (error) {
    console.error("Error deploying contracts:", error)
  }
}

// deployContracts(pxe, L1_RPC_URL, NETWORK_NAME)

const getObsidionDeployerFPC = async (pxe: PXE) => {
  // read from deployed-contracts.json
  const deployedContracts = JSON.parse(
    readFileSync("./address-registry/deployed-contracts.json", "utf8"),
  )
  console.log("deployedContracts", deployedContracts)
  const signingKey =
    deployedContracts[NETWORK_NAME + "_(browser_pxe)"].obsidionDeployerFPCSigningKey
  const obsidionDeployerFPCAddress = AztecAddress.fromString(
    deployedContracts[NETWORK_NAME + "_(browser_pxe)"].obsidionDeployerFPC,
  )
  const obsidionDeployerFPC = await getObsidionDeployerFPCWallet(
    pxe,
    obsidionDeployerFPCAddress,
    GrumpkinScalar.fromString(signingKey),
  )
  return obsidionDeployerFPC
}
