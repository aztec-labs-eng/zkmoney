import { readFileSync, writeFileSync } from "fs"
import {
  WebauthnModuleContract,
  EmailRegistryService,
  DevModuleContract,
  IdentityRegistryService,
  TESTNET_TIMEOUT,
  SendToEmailContract,
  ContractService,
  ContractName,
  ObsidionAccountContract,
  DEFAULT_CONTRACTS,
  TokenService,
  NodeContractServiceStorage,
} from "@obsidion/sdk"
import { FeeJuiceBridgeHandler } from "./fees/src/FeeJuiceBridgeHandler.js"
import { FPCDeployer } from "./fees/src/FPCDeployer.js"
import { ObsidionWalletBackend } from "./fees/src/ObsidionWalletBackend.js"
import { FPCManager } from "./fees/src/FPCManager.js"
import { SchnorrAccountContractArtifact } from "@aztec/accounts/schnorr"
import dotenv from "dotenv"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { type ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/curves/bn254"
import { deriveKeys } from "@aztec/stdlib/keys"
import { BlockNumber } from "@aztec/foundation/branded-types"
dotenv.config()

const artifactRegistryURL = "https://registry.obsidion.xyz/artifacts"

type DeployContractOptions = {
  deployerAccount?: AccountWithSecretKey
  l1Clients?: ExtendedViemWalletClient
  uploadArtifacts?: boolean
  onlyUploadArtifacts?: boolean
  includes?: (Exclude<ContractName, "tokenDripper" | "WETH" | "DAI" | "USDC"> | "sponsorFPC")[]
  deployLocalTokens?: boolean
  tokenAddresses?: {
    USDC: string
    DAI: string
    WETH: string
    tokenDripper: string
  }
  /** L1 chain ID for fee bridging (default: 31337 for sandbox, 11155111 for sepolia) */
  l1ChainId?: number
}

type ContractAddressByNetwork = {
  testnet: string
  mainnet: string
  sandbox: string
}

type ContractAddressAndArtifactHash = {
  address: ContractAddressByNetwork
  artifactHash: string
}

type ContractInfo = {
  adminAccount: ContractAddressAndArtifactHash
  webauthnModule: ContractAddressAndArtifactHash
  devModule: ContractAddressAndArtifactHash
  ecdsaR256Module: ContractAddressAndArtifactHash
  emailRegistry: ContractAddressAndArtifactHash
  identityRegistry: ContractAddressAndArtifactHash
  USDC: ContractAddressAndArtifactHash
  DAI: ContractAddressAndArtifactHash
  WETH: ContractAddressAndArtifactHash
  sponsor_fpc: ContractAddressAndArtifactHash
  tokenDripper: ContractAddressAndArtifactHash
  obsidionAccount: {
    artifactHash: string
  }
  sendToEmail: {
    artifactHash: string
  }
}

export type ContractInfoByVersion = {
  [version: string]: ContractInfo
}

export async function deployContracts(
  obsidionWallet: ObsidionWalletBackend,
  l1RpcUrl: string,
  networkName: string,
  currentVersion: string,
  newVersion: string,
  options?: DeployContractOptions,
) {
  const nodeInfo = await obsidionWallet.node.getNodeInfo()
  console.log("Node info:", nodeInfo)

  const contractService = ContractService.getInstance(
    new NodeContractServiceStorage(newVersion, networkName as any),
    obsidionWallet.node,
    obsidionWallet.pxe,
    networkName as any,
    {
      useHardcodedArtifact: process.env.USE_HARDCODED_ARTIFACT === "true",
      useLocalArtifactForToken: process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN === "true",
      useHardcodedAddresses: false,
    },
  )

  // get artifacts
  const webauthnModuleArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.webauthnModule,
  )
  const devModuleArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.devModule,
  )
  const sendToEmailArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.sendToEmail,
  )
  const obsidionAccountArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionAccount,
  )
  const emailRegistryArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.emailRegistry,
  )
  const identityRegistryArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.identityRegistry,
  )
  const sponsorFPCArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.sponsorFPC,
  )

  let localTokenArtifacts: ContractArtifact | undefined = undefined
  let localDripperArtifact: ContractArtifact | undefined = undefined
  if (options?.deployLocalTokens) {
    localTokenArtifacts = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    localDripperArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.tokenDripper,
    )
  }

  // Upload artifacts if option is enabled
  if (options?.uploadArtifacts) {
    console.log("Uploading artifacts to server...")
    try {
      if (options?.includes?.includes(DEFAULT_CONTRACTS.webauthnModule)) {
        await uploadArtifactsToServer(webauthnModuleArtifact)
      }
      if (options?.includes?.includes(DEFAULT_CONTRACTS.devModule)) {
        await uploadArtifactsToServer(devModuleArtifact)
      }
      if (options?.includes?.includes(DEFAULT_CONTRACTS.sendToEmail)) {
        await uploadArtifactsToServer(sendToEmailArtifact)
      }
      if (options?.includes?.includes(DEFAULT_CONTRACTS.obsidionAccount)) {
        await uploadArtifactsToServer(obsidionAccountArtifact)
      }
      if (options?.includes?.includes(DEFAULT_CONTRACTS.emailRegistry)) {
        await uploadArtifactsToServer(emailRegistryArtifact)
      }
      if (options?.includes?.includes(DEFAULT_CONTRACTS.identityRegistry)) {
        await uploadArtifactsToServer(identityRegistryArtifact)
      }
      if (options?.includes?.includes("sponsorFPC")) {
        await uploadArtifactsToServer(sponsorFPCArtifact)
      }

      if (options?.deployLocalTokens && localTokenArtifacts) {
        console.log("Uploading local token artifacts...")
        await uploadArtifactsToServer(localTokenArtifacts)
      }
      if (options?.deployLocalTokens && localDripperArtifact) {
        console.log("Uploading local dripper artifact...")
        await uploadArtifactsToServer(localDripperArtifact)
      }

      if (options.tokenAddresses) {
        const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
        console.log(
          "computed token artifact hash: ",
          (await computeArtifactHash(tokenArtifact)).toString(),
        )
        await uploadArtifactsToServer(tokenArtifact)

        const dripperArtifact = await contractService.getArtifactForContract(
          DEFAULT_CONTRACTS.tokenDripper,
        )
        await uploadArtifactsToServer(dripperArtifact)
      }

      console.log("All artifacts uploaded successfully")

      if (options?.onlyUploadArtifacts) {
        return
      }
    } catch (error) {
      console.error("Error uploading artifacts:", error)
    }
  }

  // Create FPC service early (needed for getting existing sponsored FPC)
  const fpcDeployer = new FPCDeployer(obsidionWallet, contractService)
  
  const isSandbox = networkName === "sandbox"
  let existingSponsoredPaymentMethod: any

  // On testnet/mainnet, register Aztec's existing Sponsored FPC first
  // This is needed to pay for admin account deployment and our FPC deployment
  if (!isSandbox) {
    existingSponsoredPaymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC()
  }
  let adminSecretKey: Fr | undefined = undefined
  let adminAccount: AccountWithSecretKey | undefined = undefined
  const ADMIN_SALT = Fr.ONE
  try {
    console.log("Setting up admin account...")

    // Use provided deployer account or create a new Schnorr admin account using ObsidionWalletBackend
    // Create a Schnorr admin account using ObsidionWalletBackend.createAdminAccount()
    // Environment variables ADMIN_SECRET_KEY
    if (process.env.ADMIN_SECRET_KEY) {
      adminSecretKey = Fr.fromString(process.env.ADMIN_SECRET_KEY)
      // createAdminAccount now handles deployment internally, using the fee payment method
      adminAccount = await obsidionWallet.getAdminAccount(adminSecretKey, ADMIN_SALT)
    } else {
      adminSecretKey = Fr.random()
      const { account } = await obsidionWallet.createAdminAccount(
        adminSecretKey,
        ADMIN_SALT,
        undefined, // signingKey (will be derived)
        existingSponsoredPaymentMethod, // fee payment method for deployment
      )
      adminAccount = account
    }

    if (!adminAccount) {
      throw new Error("Admin account not found")
    }

    console.log("Admin account:", adminAccount.getAddress().toString())
  } catch (error) {
    console.error("Error obtaining admin account:", error)
    throw error
  }

  if (!adminAccount) {
    throw new Error("Admin account not found")
  }

  const timeout = networkName.includes("testnet") ? TESTNET_TIMEOUT : undefined

  // Deploy Sponsored FPC first (before other contracts) so we can use it as fee payer
  let sponsorFPCAddress: string | undefined
  if (options?.includes?.includes("sponsorFPC")) {
    try {
      console.log("\n📦 Deploying Sponsored FPC...")

      if (!options.l1Clients) {
        throw new Error("l1Clients is required for Sponsored FPC deployment")
      }

      const l1ChainId = options.l1ChainId || (networkName === "sandbox" ? 31337 : 11155111)

      // Create bridging service
      const bridgeHandler = new FeeJuiceBridgeHandler(
        obsidionWallet,
        options.l1Clients,
        l1RpcUrl,
        l1ChainId,
      )

      // Create FPCManager with all dependencies
      const fpcManager = new FPCManager(obsidionWallet, fpcDeployer, bridgeHandler, adminAccount)

      // Deploy and fund Sponsored FPC using FPCManager
      const ourFPC = await fpcManager.deploySponsoredFPCWithFunding({
        network: networkName as "sandbox" | "testnet" | "mainnet",
        existingSponsoredPaymentMethod,
      })

      sponsorFPCAddress = ourFPC.address.toString()
    } catch (error) {
      console.error("Error deploying Sponsored FPC:", error)
      throw error
    }
  }

  // Deploy the contracts

  let webauthnModuleAddress: string
  if (options?.includes?.includes(DEFAULT_CONTRACTS.webauthnModule)) {
    try {
      console.log("Deploying WebauthnModule...")
      const webauthnModule = await WebauthnModuleContract.deploy(
        obsidionWallet,
        webauthnModuleArtifact,
      )
        .send({ from: adminAccount.getAddress() })
        .wait({
          timeout,
        })
      webauthnModuleAddress = webauthnModule.contract.address.toString() as string
      console.log("WebauthnModule deployed at:", webauthnModuleAddress)
    } catch (error) {
      console.error("Error deploying webauthn module:", error)
      throw error
    }
  }

  let devModuleAddress: string
  if (options?.includes?.includes(DEFAULT_CONTRACTS.devModule)) {
    try {
      console.log("Deploying DevModule...")
      const devModule = await DevModuleContract.deploy(obsidionWallet, devModuleArtifact)
        .send({ from: adminAccount.getAddress() })
        .wait({
          timeout,
        })
      devModuleAddress = devModule.contract.address.toString() as string
      console.log("DevModule deployed at:", devModuleAddress)
    } catch (error) {
      console.error("Error deploying dev module:", error)
      throw error
    }
  }

  // Deploy the identity registry contract
  let identityRegistryAddress: string
  if (options?.includes?.includes(DEFAULT_CONTRACTS.identityRegistry)) {
    try {
      console.log("Deploying identity registry...")

      const identityRegistry = new IdentityRegistryService(obsidionWallet, adminAccount)
      const identityRegistryContract = await identityRegistry.deployIdentityRegistry()
      identityRegistryAddress = identityRegistryContract.address.toString()
      console.log("IdentityRegistryContract deployed at:", identityRegistryAddress)
    } catch (error) {
      console.error("Error deploying identity registry:", error)
      throw error
    }
  }

  // Deploy the email registry contract
  let emailRegistryAddress: string | undefined
  if (options?.includes?.includes(DEFAULT_CONTRACTS.emailRegistry)) {
    try {
      // Deploy the email registry contract
      if (!process.env.GOOGLE_CLIENT_ID || !process.env.BACKEND_URL) {
        throw new Error("GOOGLE_CLIENT_ID or BACKEND_URL is not set")
      }

      const networkId = (await (await obsidionWallet.node.getBlock(BlockNumber(1)))?.hash())?.toString() || ""
      console.log("Network ID:", networkId)

      const emailRegistryService = new EmailRegistryService(
        obsidionWallet,
        adminAccount,
        process.env.BACKEND_URL || "https://registry.obsidion.xyz/email",
        process.env.GOOGLE_CLIENT_ID,
        networkId,
      )

      const emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
      emailRegistryAddress = emailRegistryContract.address.toString()
      console.log("EmailRegistryContract deployed at:", emailRegistryAddress)
    } catch (error) {
      console.error("Error deploying email registry:", error)
      throw error
    }
  }

  if (options?.includes?.includes(DEFAULT_CONTRACTS.sendToEmail)) {
    try {
      // Deploy the account escrow contract
      const secret = Fr.random()
      const pubKeys = (await deriveKeys(secret)).publicKeys
      const emailHash = Fr.random()
      let amount = 0

      if (!emailRegistryAddress) {
        // try to fetch the address from json file
        const existingDeployedAddress = readFileSync(
          "./address-registry/deployed-contracts.json",
          "utf8",
        )
        const existingDeployedAddressData = JSON.parse(existingDeployedAddress)
        emailRegistryAddress =
          existingDeployedAddressData[newVersion].emailRegistry.address[networkName]
        if (!emailRegistryAddress) {
          throw new Error("Email registry address is not set")
        }
      }

      const escrow = SendToEmailContract.deployWithPublicKeys(
        pubKeys,
        obsidionWallet,
        sendToEmailArtifact,
        amount,
        emailHash,
        AztecAddress.ZERO,
        AztecAddress.fromString(emailRegistryAddress),
      )

      console.log("checking escrow registration")
      await escrow.register({ skipClassPublication: false })
      const instance = await escrow.getInstance()
      const partialAddress = await escrow.partialAddress
      if (!partialAddress) {
        throw new Error("Partial address is undefined")
      }
      await obsidionWallet.registerContract(instance, sendToEmailArtifact, secret)
      console.log("checking escrow send")
      await escrow.send({ from: adminAccount.getAddress() }).wait({
        timeout,
      })

      console.log("sendToEmail deployed")
    } catch (error) {
      console.error("Error deploying account escrow:", error)
      throw error
    }
  }

  if (options?.includes?.includes(DEFAULT_CONTRACTS.obsidionAccount)) {
    // deploy an obsidion account just for the sake of class registration
    try {
      // Publicly-register the obsidion account contract class
      const ret = await ObsidionAccountContract.deploy(obsidionWallet, obsidionAccountArtifact)
        .send({
          from: adminAccount.getAddress(),
          skipClassPublication: false,
        })
        .wait({
          timeout,
        })

      console.log("ObsidionAccountContract deployed at:", ret.contract.address.toString())
      if (ret.instance.currentContractClassId) {
        const contractClassMetada = await obsidionWallet.pxe.getContractClassMetadata(
          ret.instance.currentContractClassId,
        )

        if (contractClassMetada.isContractClassPubliclyRegistered) {
          console.log("Contract class is publicly registered!!!")
        } else {
          console.log("Contract class is not publicly registered...")
        }
      }
    } catch (error) {
      console.error("Error deploying account escrow:", error)
      throw error
    }
  }

  // Initialize token variables
  let tokenDripperArtifactHash: string = ""
  let tokenArtifactHash: string = ""

  let deployedAddresses: { name: string; address: string }[] = []
  let deployedDripperAddress: string = ""

  if (options?.tokenAddresses && !options?.deployLocalTokens) {
    const { USDC, tokenDripper } = options.tokenAddresses

    const tokenDripperInstance = await obsidionWallet.node.getContract(
      AztecAddress.fromString(tokenDripper),
    )
    if (!tokenDripperInstance) {
      throw new Error("Token dripper contract not found")
    }
    const tokenDripperClass = await obsidionWallet.node.getContractClass(
      tokenDripperInstance.currentContractClassId,
    )
    if (!tokenDripperClass) {
      throw new Error("Token dripper class not found")
    }
    const dripperArtifactHash = tokenDripperClass.artifactHash
    if (!dripperArtifactHash) {
      throw new Error("Token dripper artifact hash not found")
    }
    tokenDripperArtifactHash = dripperArtifactHash.toString()

    const tokenContractInstance = await obsidionWallet.node.getContract(
      AztecAddress.fromString(USDC),
    )
    if (!tokenContractInstance) {
      throw new Error("Token contract not found")
    }
    const tokenClass = await obsidionWallet.node.getContractClass(
      tokenContractInstance.currentContractClassId,
    )
    if (!tokenClass) {
      throw new Error("Token class not found")
    }
    const contractArtifactHash = tokenClass.artifactHash
    if (!contractArtifactHash) {
      throw new Error("Token artifact hash not found")
    }
    tokenArtifactHash = contractArtifactHash.toString()
  } else if (options?.deployLocalTokens && localTokenArtifacts && localDripperArtifact) {
    try {
      console.log("Deploying local tokens...")

      const tokenService = await TokenService.create(obsidionWallet, adminAccount)

      const dripper = await tokenService.deployDripper({ deployerAccount: adminAccount })
      deployedDripperAddress = dripper.address.toString()
      console.log("Dripper deployed at:", deployedDripperAddress)

      tokenDripperArtifactHash = (await computeArtifactHash(localDripperArtifact)).toString()
      console.log("Dripper artifact hash:", tokenDripperArtifactHash)

      const tokens = [
        { name: "USDC", symbol: "USDC", decimals: 6 },
        { name: "DAI", symbol: "DAI", decimals: 9 },
        { name: "WETH", symbol: "WETH", decimals: 18 },
      ]

      for (let i = 0; i < 3; i++) {
        const deployedToken = await tokenService.deployToken(
          tokens[i].name,
          tokens[i].symbol,
          tokens[i].decimals,
          { minter: dripper.address },
        )

        deployedAddresses.push({
          name: tokens[i].name,
          address: deployedToken.address.toString(),
        })
      }

      tokenArtifactHash = (await computeArtifactHash(localTokenArtifacts)).toString()
      console.log("Token artifact hash:", tokenArtifactHash)

      console.log("Local tokens deployed:", deployedAddresses)
    } catch (error) {
      console.error("Error deploying local tokens:", error)
      throw error
    }
  }

  // Read existing deployed contracts data
  let existingDeployedAddress: ContractInfoByVersion = {}
  try {
    const existingContent = readFileSync("./address-registry/deployed-contracts.json", "utf8")
    existingDeployedAddress = JSON.parse(existingContent)
  } catch (error) {
    console.log("No existing deployed-contracts.json found or error reading it. Creating new file.")
  }

  // Get existing contract info for this version, or create new one
  const existingContractInfo = existingDeployedAddress[currentVersion] || {
    adminAccount: {
      address: { testnet: "", mainnet: "", sandbox: "" },
      artifactHash: "",
    },
    webauthnModule: {
      address: { testnet: "", mainnet: "", sandbox: "" },
      artifactHash: "",
    },
    devModule: {
      address: { testnet: "", mainnet: "", sandbox: "" },
      artifactHash: "",
    },
    ecdsaR256Module: {
      address: { testnet: "", mainnet: "", sandbox: "" },
      artifactHash: "",
    },
    emailRegistry: {
      address: { testnet: "", mainnet: "", sandbox: "" },
      artifactHash: "",
    },
    identityRegistry: {
      address: { testnet: "", mainnet: "", sandbox: "" },
      artifactHash: "",
    },
    USDC: {
      address: { testnet: "", mainnet: "", sandbox: "" },
      artifactHash: "",
    },
    DAI: {
      address: { testnet: "", mainnet: "", sandbox: "" },
      artifactHash: "",
    },
    WETH: {
      address: { testnet: "", mainnet: "", sandbox: "" },
      artifactHash: "",
    },
    sponsor_fpc: {
      address: { testnet: "", mainnet: "", sandbox: "" },
      artifactHash: "",
    },
    tokenDripper: {
      address: { testnet: "", mainnet: "", sandbox: "" },
      artifactHash: "",
    },
    obsidionAccount: {
      artifactHash: "",
    },
    accountEscrow: {
      artifactHash: "",
    },
  }

  // Update only the contracts that were deployed or have new data

  const updatedContractInfo: ContractInfo = {
    ...existingContractInfo,
  }

  // Update admin account address
  updatedContractInfo.adminAccount = {
    address: {
      ...existingContractInfo.adminAccount?.address,
      [networkName]: adminAccount.getAddress().toString(),
    },
    artifactHash: (await computeArtifactHash(SchnorrAccountContractArtifact)).toString(),
  }

  // Only update webauthnModule if it was deployed
  if (options?.includes?.includes(DEFAULT_CONTRACTS.webauthnModule)) {
    updatedContractInfo.webauthnModule = {
      address: {
        ...existingContractInfo.webauthnModule.address,
        [networkName]: webauthnModuleAddress!,
      },
      artifactHash: (await computeArtifactHash(webauthnModuleArtifact)).toString(),
    }
  }

  // Only update devModule if it was deployed
  if (options?.includes?.includes(DEFAULT_CONTRACTS.devModule)) {
    updatedContractInfo.devModule = {
      address: {
        ...existingContractInfo.devModule.address,
        [networkName]: devModuleAddress!,
      },
      artifactHash: (await computeArtifactHash(devModuleArtifact)).toString(),
    }
  }

  // Only update emailRegistry if it was deployed
  if (options?.includes?.includes(DEFAULT_CONTRACTS.emailRegistry)) {
    updatedContractInfo.emailRegistry = {
      address: {
        ...existingContractInfo.emailRegistry.address,
        [networkName]: emailRegistryAddress!,
      },
      artifactHash: (await computeArtifactHash(emailRegistryArtifact)).toString(),
    }
  }

  // Only update identityRegistry if it was deployed
  if (options?.includes?.includes(DEFAULT_CONTRACTS.identityRegistry)) {
    updatedContractInfo.identityRegistry = {
      address: {
        ...existingContractInfo.identityRegistry.address,
        [networkName]: identityRegistryAddress!,
      },
      artifactHash: (await computeArtifactHash(identityRegistryArtifact)).toString(),
    }
  }

  // Update token addresses and artifact hashes if tokenAddresses option is provided
  if (options?.tokenAddresses || (options?.deployLocalTokens && deployedAddresses.length > 0)) {
    updatedContractInfo.USDC = {
      address: {
        ...existingContractInfo.USDC.address,
        [networkName]: options.tokenAddresses?.USDC || deployedAddresses[0].address,
      },
      artifactHash: tokenArtifactHash,
    }
    updatedContractInfo.DAI = {
      address: {
        ...existingContractInfo.DAI.address,
        [networkName]: options.tokenAddresses?.DAI || deployedAddresses[1].address,
      },
      artifactHash: tokenArtifactHash,
    }
    updatedContractInfo.WETH = {
      address: {
        ...existingContractInfo.WETH.address,
        [networkName]: options.tokenAddresses?.WETH || deployedAddresses[2].address,
      },
      artifactHash: tokenArtifactHash,
    }
    updatedContractInfo.tokenDripper = {
      address: {
        ...existingContractInfo.tokenDripper.address,
        [networkName]: options.tokenAddresses?.tokenDripper || deployedDripperAddress,
      },
      artifactHash: tokenDripperArtifactHash,
    }
  }

  // Update artifact hashes for contracts that don't have network-specific addresses
  if (options?.includes?.includes(DEFAULT_CONTRACTS.obsidionAccount)) {
    updatedContractInfo.obsidionAccount = {
      artifactHash: (await computeArtifactHash(obsidionAccountArtifact)).toString(),
    }
  }

  if (options?.includes?.includes(DEFAULT_CONTRACTS.sendToEmail)) {
    updatedContractInfo.sendToEmail = {
      artifactHash: (await computeArtifactHash(sendToEmailArtifact)).toString(),
    }
  }

  // Update sponsor_fpc if it was deployed
  if (options?.includes?.includes("sponsorFPC") && sponsorFPCAddress) {
    updatedContractInfo.sponsor_fpc = {
      address: {
        ...existingContractInfo.sponsor_fpc?.address,
        [networkName]: sponsorFPCAddress,
      },
      artifactHash: (await computeArtifactHash(sponsorFPCArtifact)).toString(),
    }
  }

  // Merge with existing data
  const contractInfoByVersion: ContractInfoByVersion = {
    ...existingDeployedAddress,
    [newVersion]: updatedContractInfo,
  }

  console.log("contractInfoByVersion: ", contractInfoByVersion[newVersion])

  writeFileSync(
    "./address-registry/deployed-contracts.json",
    JSON.stringify(contractInfoByVersion, null, 2),
  )

  console.log("Contract addresses written to deployed-contracts.json")
}

async function uploadArtifactsToServer(artifact: ContractArtifact) {
  const response = await request({
    method: "POST",
    url: artifactRegistryURL,
    body: artifact,
  })

  // TODO: verify that the returned artifact hash is the same as the computed artifact hash
  console.log("Artifact uploaded of " + artifact.name + " to server:", response)
}

async function request({ url, method, body }: { url: string; method: string; body?: unknown }) {
  const response = await fetch(url, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      "Content-Type": "application/json",
    },
  })
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${url}: ${response.status} ${
        response.statusText
      } | ${await response.text()}`,
    )
  }
  return await response.json()
}
