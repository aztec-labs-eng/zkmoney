import {
  type PXE,
  AztecAddress,
  GrumpkinScalar,
  AccountManager,
  Fr,
  createAztecNodeClient,
  AccountWallet,
  FeeJuicePaymentMethod,
  deriveKeys,
  AztecNode,
} from "@aztec/aztec.js"
import { parseUnits } from "viem"
// import { TokenContract, TokenContractArtifact } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { readFileSync, writeFileSync } from "fs"
import {
  WebauthnModuleContract,
  EmailRegistryService,
  getObsidionDeployerFPCWallet,
  DevModuleContract,
  IdentityRegistryService,
  createFeeJuiceDeployer,
  OBSIDION_DEPLOYER_SECRET_KEY,
  ObsidionDeployerFPCContractClass,
  ObsidionDeployerFPCContractArtifact,
  TESTNET_TIMEOUT,
  AccountEscrowContract,
  FEE_MULTIPLIER,
} from "@obsidion/kernel"
import dotenv from "dotenv"
import { computePartialAddress } from "@aztec/stdlib/contract"
import { type ExtendedViemWalletClient } from "@aztec/ethereum"
dotenv.config()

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
  burnerContract: boolean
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

export async function deployContracts(
  pxe: PXE,
  aztecNode: AztecNode,
  nodeUrl: string,
  l1RpcUrl: string,
  networkName: string,
  deployer?: AccountWallet,
  l1Clients?: ExtendedViemWalletClient,
) {
  const pxeInfo = await pxe.getPXEInfo()
  console.log("PXE info:", pxeInfo)

  const nodeInfo = await pxe.getNodeInfo()
  console.log("Node info:", nodeInfo)

  try {
    console.log("Deploying contracts...")

    const feeJuiceDeployer = await createFeeJuiceDeployer(
      pxe,
      aztecNode,
      l1RpcUrl,
      networkName.includes("testnet"),
      {
        l1Clients,
        deployer,
      },
    )

    const { obsidionDeployerFPC, obsidionDeployerFPCSigningKey } = await feeJuiceDeployer.setup()

    console.log("Deployer:", obsidionDeployerFPC.getAddress().toString())
    console.log("Deployer signing key:", obsidionDeployerFPCSigningKey)

    // const obsidionDeployerFPC = await getObsidionDeployerFPC(pxe, nodeUrl, networkName)

    const timeout = networkName.includes("testnet") ? TESTNET_TIMEOUT : undefined
    const fee = {
      paymentMethod: new FeeJuicePaymentMethod(obsidionDeployerFPC.getAddress()),
      gasSettings: {
        maxFeesPerGas: (await pxe.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
      },
    }

    // Deploy the contract
    console.log("Deploying WebauthnModule...")
    const webauthnModule = await WebauthnModuleContract.deploy(obsidionDeployerFPC)
      .send({ fee })
      .wait({
        timeout,
      }) 
    const webauthnModuleAddress = webauthnModule.contract.address.toString() as string
    console.log("WebauthnModule deployed at:", webauthnModuleAddress)

    console.log("Deploying DevModule...")
    const devModule = await DevModuleContract.deploy(obsidionDeployerFPC).send({ fee }).wait({
      timeout,
    })
    const devModuleAddress = devModule.contract.address.toString() as string
    console.log("DevModule deployed at:", devModuleAddress)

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
        .send({ fee })
        .wait({
          timeout,
        })

      console.log("token address: ", token.contract.address.toString())

      const tokenContract: TokenContract = token.contract
      const amount = parseUnits(asset.amount, asset.decimals)
      console.log("amount: ", amount)

      console.log(`Minting ${asset.symbol} to public...`)
      await tokenContract.methods
        .mint_to_public(obsidionDeployerFPC.getAddress(), amount)
        .send({ fee })
        .wait({
          timeout,
        })

      console.log(`Minting ${asset.symbol} to private...`)
      await tokenContract.methods
        .mint_to_private(obsidionDeployerFPC.getAddress(), obsidionDeployerFPC.getAddress(), amount)
        .send({ fee })
        .wait({
          timeout,
        })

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

    // Deploy the identity registry contract
    console.log("Deploying identity registry...")
    const identityRegistry = new IdentityRegistryService(obsidionDeployerFPC)

    const identityRegistryContract = await identityRegistry.deployIdentityRegistry()
    const identityRegistryAddress = identityRegistryContract.address.toString()
    console.log("IdentityRegistryContract deployed at:", identityRegistryAddress)

    // Deploy the email registry contract
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.BACKEND_URL) {
      throw new Error("GOOGLE_CLIENT_ID or BACKEND_URL is not set")
    }

    const networkId = (await (await pxe.getBlock(1))?.hash())?.toString() || ""
    console.log("Network ID:", networkId)

    const emailRegistryService = new EmailRegistryService(
      obsidionDeployerFPC,
      process.env.BACKEND_URL || "https://registry.obsidion.xyz/email",
      process.env.GOOGLE_CLIENT_ID,
      networkId,
    )

    const emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    console.log("EmailRegistryContract deployed at:", emailRegistryContract.address.toString())

    // Deploy the burner contract
    const secret = Fr.random()
    const pubKeys = (await deriveKeys(secret)).publicKeys
    const emailHash = Fr.random()
    let amount = 0

    const escrow = AccountEscrowContract.deployWithPublicKeys(
      pubKeys,
      obsidionDeployerFPC,
      amount,
      emailHash,
      obsidionDeployerFPC.getAddress(),
    )

    console.log("checking escrow registration")
    await escrow.register({ skipClassRegistration: false })
    const instance = await escrow.getInstance()
    const partialAddress = await escrow.partialAddress
    if (!partialAddress) {
      throw new Error("Partial address is undefined")
    }
    await pxe.registerContract({ instance: instance, artifact: AccountEscrowContract.artifact })
    await pxe.registerAccount(secret, partialAddress)
    console.log("checking escrow send")
    await escrow.send({ fee: { paymentMethod: fee.paymentMethod } }).wait({
      timeout,
    })

    const deployedContracts: DeployedContractAddresses = {
      obsidionDeployerFPC: obsidionDeployerFPC.getAddress().toString(),
      obsidionDeployerFPCSigningKey: obsidionDeployerFPCSigningKey,
        webauthnModule: webauthnModuleAddress,
        devModule: devModuleAddress,
        tokens: formattedTokens as DeployedContractAddresses["tokens"],
      fpcAddress: obsidionDeployerFPC.getAddress().toString(),
      emailRegistry: emailRegistryContract.address.toString(),
      identityRegistry: identityRegistryAddress.toString(),
      burnerContract: true,
    }

    let existingDeployedAddress: DEPLOYED_ADDRESS = {}
    try {
      const existingContent = readFileSync("./address-registry/deployed-contracts.json", "utf8")
      existingDeployedAddress = JSON.parse(existingContent)
    } catch (error) {
      console.log(
        "No existing deployed-contracts.json found or error reading it. Creating new file.",
      )
    }
    // Merge with existing data
    const DEPLOYED_ADDRESS: DEPLOYED_ADDRESS = {
      ...existingDeployedAddress,
      [networkName]: deployedContracts,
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

// deployContracts(pxe, L1_RPC_URL, NETWORK_NAME)

const getObsidionDeployerFPC = async (pxe: PXE, aztecNode: AztecNode, nodeUrl: string, networkName: string) => {
  // read from deployed-contracts.json
  const deployedContracts = JSON.parse(
    readFileSync("./address-registry/deployed-contracts.json", "utf8"),
  )
  console.log("deployedContracts", deployedContracts)
  const signingKey = deployedContracts[networkName].obsidionDeployerFPCSigningKey
  const obsidionDeployerFPCAddress = AztecAddress.fromString(
    deployedContracts[networkName].obsidionDeployerFPC,
  )

  console.log("obsidionDeployerFPCAddress", obsidionDeployerFPCAddress)
  console.log("signingKey", signingKey)
  let obsidionDeployerFPC

  try {
    obsidionDeployerFPC = await getObsidionDeployerFPCWallet(
      pxe,
      aztecNode,
      obsidionDeployerFPCAddress,
      GrumpkinScalar.fromString(signingKey),
    )
  } catch (error) {
    console.log("obsidionDeployerFPCWallet not found in pxe, so fetching from node")
    // in case pxe is no longer the instance that deployed the contract
    const node = createAztecNodeClient(nodeUrl)
    const contract = await node.getContract(obsidionDeployerFPCAddress)
    if (!contract) {
      throw new Error("Contract not found")
    }
    obsidionDeployerFPC = await (
      await AccountManager.create(
        pxe,
        Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
        new ObsidionDeployerFPCContractClass(GrumpkinScalar.fromString(signingKey), aztecNode),
        contract.salt,
      )
    ).getWallet()

    await pxe.registerAccount(
      Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
      await computePartialAddress(contract),
    )
    await pxe.registerContract({
      instance: contract,
      artifact: ObsidionDeployerFPCContractArtifact,
    })
  }
  console.log("obsidionDeployerFPC", obsidionDeployerFPC.getAddress().toString())
  return obsidionDeployerFPC
}

//
export async function deployEscrow(
  pxe: PXE,
  aztecNode: AztecNode,
  nodeUrl: string,
  l1RpcUrl: string,
  networkName: string,
  deployer?: AccountWallet,
  l1Clients?: ExtendedViemWalletClient,
) {
  const obsidionDeployerFPC = await getObsidionDeployerFPC(pxe, aztecNode, nodeUrl, networkName)
  const timeout = networkName.includes("testnet") ? TESTNET_TIMEOUT : undefined
  const fee = {
    paymentMethod: new FeeJuicePaymentMethod(obsidionDeployerFPC.getAddress()),
    gasSettings: {
      maxFeesPerGas: (await pxe.getCurrentBaseFees()),
    },
  }
  // Deploy the burner contract
  const secret = Fr.random()
  const pubKeys = (await deriveKeys(secret)).publicKeys
  const emailHash = Fr.random()
  let amount = 0

  const escrow = AccountEscrowContract.deployWithPublicKeys(
    pubKeys,
    obsidionDeployerFPC,
    amount,
    emailHash,
    obsidionDeployerFPC.getAddress(),
  )

  console.log("checking escrow registration")
  await escrow.register({ skipClassRegistration: false })
  const instance = await escrow.getInstance()
  const partialAddress = await escrow.partialAddress
  if (!partialAddress) {
    throw new Error("Partial address is undefined")
  }
  await pxe.registerContract({ instance: instance, artifact: AccountEscrowContract.artifact })
  await pxe.registerAccount(secret, partialAddress)
  console.log("checking escrow send")
  await escrow.send({ fee: { paymentMethod: fee.paymentMethod } }).wait({
    timeout,
  })


  // Read existing deployed contracts
  let existingDeployedAddress: DEPLOYED_ADDRESS = {}
  try {
    const existingContent = readFileSync("./address-registry/deployed-contracts.json", "utf8")
    existingDeployedAddress = JSON.parse(existingContent)
  } catch (error) {
    console.log(
      "No existing deployed-contracts.json found or error reading it. Creating new file.",
    )
  }

  // Get existing contracts for this network or create default structure
  const existingContracts = existingDeployedAddress[networkName] || {
    obsidionDeployerFPC: obsidionDeployerFPC.getAddress().toString(),
    obsidionDeployerFPCSigningKey: "", // This will need to be filled if missing
    webauthnModule: "",
    devModule: "",
    tokens: { ETH: "", DAI: "", USDC: "" },
    fpcAddress: obsidionDeployerFPC.getAddress().toString(),
    emailRegistry: "",
    identityRegistry: "",
    burnerContract: false,
  }

  // Update only the identity registry and burner contract
  const updatedContracts: DeployedContractAddresses = {
    ...existingContracts,
    burnerContract: true,
  }

  // Merge with existing data
  const DEPLOYED_ADDRESS: DEPLOYED_ADDRESS = {
    ...existingDeployedAddress,
    [networkName]: updatedContracts,
  }
  
  console.log("Updated DEPLOYED_ADDRESS:", DEPLOYED_ADDRESS)
  writeFileSync(
    "./address-registry/deployed-contracts.json",
    JSON.stringify(DEPLOYED_ADDRESS, null, 2),
  )

  console.log("Identity registry and burner contract addresses updated in deployed-contracts.json")
}
