import { readFileSync, writeFileSync } from "fs"
import {
  WebauthnModuleContract,
  EmailRegistryService,
  DevModuleContract,
  IdentityRegistryService,
  createFpcDeployer,
  OBSIDION_DEPLOYER_SECRET_KEY,
  ObsidionDeployerFPCContractClass,
  TESTNET_TIMEOUT,
  AccountEscrowContract,
  ContractService,
  ContractName,
  ObsidionAccountContract,
  DEFAULT_CONTRACTS,
  TokenService,
  ObsidionWallet,
  NodeContractServiceStorage,
} from "@obsidion/sdk"
import { getObsidionDeployerFPCWallet } from "../aztec-contracts/dist/services/ObsidionDeployerFPCContractClass.js"
import dotenv from "dotenv"
import { computeArtifactHash, computePartialAddress } from "@aztec/stdlib/contract"
import { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { GrumpkinScalar } from "@aztec/aztec.js/fields"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { deriveKeys } from "@aztec/stdlib/keys"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { BlockNumber } from "@aztec/foundation/branded-types"
dotenv.config()

const artifactRegistryURL = "https://registry.obsidion.xyz/artifacts"

type DeployContractOptions = {
  deployerOfDeployerFPC?: AccountWithSecretKey
  l1Clients?: ExtendedViemWalletClient
  uploadArtifacts?: boolean
  onlyUploadArtifacts?: boolean
  includes?: Exclude<ContractName, "tokenDripper" | "WETH" | "DAI" | "USDC">[]
  deployLocalTokens?: boolean
  tokenAddresses?: {
    USDC: string
    DAI: string
    WETH: string
    tokenDripper: string
  }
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
  obsidionDeployerFPC: ContractAddressAndArtifactHash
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
  accountEscrow: {
    artifactHash: string
  }
}

export type ContractInfoByVersion = {
  [version: string]: ContractInfo
}

export async function deployContracts(
  obsidionWallet: ObsidionWallet,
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
    },
  )

  // get artifacts
  const webauthnModuleArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.webauthnModule,
  )
  const devModuleArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.devModule,
  )
  const escrowArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.accountEscrow,
  )
  const obsidionAccountArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionAccount,
  )
  const obsidionDeployerFPCArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionDeployerFPC,
  )
  const emailRegistryArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.emailRegistry,
  )
  const identityRegistryArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.identityRegistry,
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
      if (options?.includes?.includes(DEFAULT_CONTRACTS.obsidionDeployerFPC)) {
        await uploadArtifactsToServer(obsidionDeployerFPCArtifact)
      }
      if (options?.includes?.includes(DEFAULT_CONTRACTS.webauthnModule)) {
        await uploadArtifactsToServer(webauthnModuleArtifact)
      }
      if (options?.includes?.includes(DEFAULT_CONTRACTS.devModule)) {
        await uploadArtifactsToServer(devModuleArtifact)
      }
      if (options?.includes?.includes(DEFAULT_CONTRACTS.accountEscrow)) {
        await uploadArtifactsToServer(escrowArtifact)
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

  let obsidionDeployerFPC: BaseAccount
  let obsidionDeployerFPCSigningKey: string

  try {
    console.log("Deploying contracts...")

    if (options?.includes?.includes(DEFAULT_CONTRACTS.obsidionDeployerFPC)) {
      const feeJuiceDeployer = await createFpcDeployer(
        obsidionWallet,
        l1RpcUrl,
        networkName.includes("testnet"),
        {
          l1Clients: options?.l1Clients,
          deployer: options?.deployerOfDeployerFPC,
        },
      )

      if (!feeJuiceDeployer) {
        throw new Error("FPCDeployer not found")
      }
      const {
        obsidionDeployerFPC: _obsidionDeployerFPC,
        obsidionDeployerFPCSigningKey: _obsidionDeployerFPCSigningKey,
      } = await feeJuiceDeployer.setup()
      obsidionDeployerFPC = _obsidionDeployerFPC
      obsidionDeployerFPCSigningKey = _obsidionDeployerFPCSigningKey
    } else {
      const {
        obsidionDeployerFPC: _obsidionDeployerFPC,
        obsidionDeployerFPCSigningKey: _obsidionDeployerFPCSigningKey,
      } = await getDeployedObsidionDeployerFPC(obsidionWallet, currentVersion, networkName)
      obsidionDeployerFPC = _obsidionDeployerFPC
      obsidionDeployerFPCSigningKey = _obsidionDeployerFPCSigningKey

      contractService.setContractAddress(
        DEFAULT_CONTRACTS.obsidionDeployerFPC,
        _obsidionDeployerFPC.getAddress(),
      )
    }

    console.log("Deployer:", obsidionDeployerFPC.getAddress().toString())
    console.log("Deployer signing key:", obsidionDeployerFPCSigningKey)
  } catch (error) {
    console.error("Error obtaining obsidion deployer fpc:", error)
    throw error
  }

  if (!obsidionDeployerFPC || !obsidionDeployerFPCSigningKey) {
    throw new Error("Obsidion deployer fpc not found")
  }

  const timeout = networkName.includes("testnet") ? TESTNET_TIMEOUT : undefined
  // const fee = {
  //   paymentMethod: new FeeJuicePaymentMethod(obsidionDeployerFPC.getAddress()),
  //   gasSettings: {
  //     maxFeesPerGas: (await pxe.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
  //   },
  // }

  // Deploy the contract

  let webauthnModuleAddress: string
  if (options?.includes?.includes(DEFAULT_CONTRACTS.webauthnModule)) {
    try {
      console.log("Deploying WebauthnModule...")
      const webauthnModule = await WebauthnModuleContract.deploy(
        obsidionWallet,
        webauthnModuleArtifact,
      )
        .send({ from: obsidionDeployerFPC.getAddress() })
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
        .send({ from: obsidionDeployerFPC.getAddress() })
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

  // let ecdsaR256ModuleAddress: string
  // if (options?.includes?.includes(DEFAULT_CONTRACTS.ecdsaR256Module)) {
  //   try {
  //     console.log("Deploying EcdsaR256Module...")
  //     const ecdsaR256Module = await EcdsaR256ModuleContract.deploy(
  //       obsidionWallet,
  //       ecdsaR256ModuleArtifact,
  //     )
  //       .send({ from: obsidionDeployerFPC.getAddress() })
  //       .wait({
  //         timeout,
  //       })
  //     ecdsaR256ModuleAddress = ecdsaR256Module.contract.address.toString() as string
  //     console.log("EcdsaR256Module deployed at:", ecdsaR256ModuleAddress)
  //   } catch (error) {
  //     console.error("Error deploying ecdsa r256 module:", error)
  //     throw error
  //   }
  // }

  // Deploy the identity registry contract
  let identityRegistryAddress: string
  if (options?.includes?.includes(DEFAULT_CONTRACTS.identityRegistry)) {
    try {
      console.log("Deploying identity registry...")

      const identityRegistry = new IdentityRegistryService(obsidionWallet, obsidionDeployerFPC)
      const identityRegistryContract = await identityRegistry.deployIdentityRegistry()
      identityRegistryAddress = identityRegistryContract.address.toString()
      console.log("IdentityRegistryContract deployed at:", identityRegistryAddress)
    } catch (error) {
      console.error("Error deploying identity registry:", error)
      throw error
    }
  }

  // Deploy the email registry contract
  let emailRegistryAddress: string
  if (options?.includes?.includes(DEFAULT_CONTRACTS.emailRegistry)) {
    try {
      // Deploy the email registry contract
      if (!process.env.GOOGLE_CLIENT_ID || !process.env.BACKEND_URL) {
        throw new Error("GOOGLE_CLIENT_ID or BACKEND_URL is not set")
      }

      const networkId =
        (await obsidionWallet.node.getBlock(BlockNumber(1)))?.hash()?.toString() || ""
      console.log("Network ID:", networkId)

      const emailRegistryService = new EmailRegistryService(
        obsidionWallet,
        obsidionDeployerFPC,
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

  if (options?.includes?.includes(DEFAULT_CONTRACTS.accountEscrow)) {
    try {
      // Deploy the account escrow contract
      const secret = Fr.random()
      const pubKeys = (await deriveKeys(secret)).publicKeys
      const emailHash = Fr.random()
      let amount = 0

      const escrow = AccountEscrowContract.deployWithPublicKeys(
        pubKeys,
        obsidionWallet,
        escrowArtifact,
        amount,
        emailHash,
        AztecAddress.ZERO,
      )

      console.log("checking escrow registration")
      await escrow.register({ skipClassPublication: false })
      const instance = await escrow.getInstance()
      const partialAddress = await escrow.partialAddress
      if (!partialAddress) {
        throw new Error("Partial address is undefined")
      }
      await obsidionWallet.registerContract(instance, escrowArtifact, secret)
      console.log("checking escrow send")
      await escrow.send({ from: obsidionDeployerFPC.getAddress() }).wait({
        timeout,
      })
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
          from: obsidionDeployerFPC.getAddress(),
          skipClassPublication: false,
        })
        .wait({
          timeout,
        })

      console.log("ObsidionAccountContract deployed at:", ret.contract.address.toString())
      if (ret.contract.instance?.currentContractClassId) {
        const contractClassMetada = await obsidionWallet.pxe.getContractClassMetadata(
          ret.contract.instance.currentContractClassId,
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

      const tokenService = await TokenService.create(obsidionWallet, obsidionDeployerFPC)

      const dripper = await tokenService.deployDripper(obsidionDeployerFPC)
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
          dripper.address,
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
    obsidionDeployerFPC: {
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

  if (options?.includes?.includes(DEFAULT_CONTRACTS.obsidionDeployerFPC)) {
    updatedContractInfo.obsidionDeployerFPC = {
      address: {
        ...existingContractInfo.obsidionDeployerFPC.address,
        [networkName]: obsidionDeployerFPC.getAddress().toString(),
      },
      artifactHash: (await computeArtifactHash(obsidionDeployerFPCArtifact)).toString(),
    }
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

  // // Only update ecdsaR256Module if it was deployed
  // if (options?.includes?.includes(DEFAULT_CONTRACTS.ecdsaR256Module)) {
  //   updatedContractInfo.ecdsaR256Module = {
  //     address: {
  //       ...existingContractInfo.ecdsaR256Module.address,
  //       [networkName]: ecdsaR256ModuleAddress!,
  //     },
  //     artifactHash: (await computeArtifactHash(ecdsaR256ModuleArtifact)).toString(),
  //   }
  // }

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

  if (options?.includes?.includes(DEFAULT_CONTRACTS.accountEscrow)) {
    updatedContractInfo.accountEscrow = {
      artifactHash: (await computeArtifactHash(escrowArtifact)).toString(),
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

// Only called when obsidionDeployerFPC has already been deployed,
// and its address is available in deployed-contracts.json
const getDeployedObsidionDeployerFPC = async (
  obsidionWallet: ObsidionWallet,
  version: string,
  networkName: string,
): Promise<{
  obsidionDeployerFPC: BaseAccount
  obsidionDeployerFPCSigningKey: string
}> => {
  // read from deployed-contracts.json
  const contractInfo = JSON.parse(
    readFileSync("./address-registry/deployed-contracts.json", "utf8"),
  )

  // Signing key is now stored in environment variable
  const signingKey = process.env.OBSIDION_DEPLOYER_SIGNING_KEY
  if (!signingKey) {
    throw new Error("OBSIDION_DEPLOYER_SIGNING_KEY environment variable is not set")
  }

  const obsidionDeployerFPCAddress = AztecAddress.fromString(
    contractInfo[version].obsidionDeployerFPC.address[networkName],
  )

  console.log("obsidionDeployerFPCAddress: ", obsidionDeployerFPCAddress)
  console.log("signingKey (from env): ", signingKey)
  let obsidionDeployerFPC

  const contract = await obsidionWallet.node.getContract(obsidionDeployerFPCAddress)

  if (!contract) {
    throw new Error("Contract not found")
  }

  try {
    obsidionDeployerFPC = await getObsidionDeployerFPCWallet(
      obsidionWallet,
      obsidionDeployerFPCAddress,
      GrumpkinScalar.fromString(signingKey),
    )
  } catch (error) {
    console.log("error: ", error)
    console.log("obsidionDeployerFPCWallet not found in pxe, so fetching from node")
    // in case pxe is no longer the instance that deployed the contract
    if (!contract) {
      throw new Error("Contract not found")
    }
    obsidionDeployerFPC = await (
      await AccountManager.create(
        obsidionWallet,
        Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
        await ObsidionDeployerFPCContractClass.create(
          GrumpkinScalar.fromString(signingKey),
          obsidionWallet.node,
          obsidionDeployerFPCAddress,
        ),
        contract.salt,
      )
    ).getAccount()
  }

  const obsidionDeployerFPCArtifact = await ContractService.getInstance().getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionDeployerFPC,
  )

  await obsidionWallet.registerContract(
    contract,
    obsidionDeployerFPCArtifact,
    Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
  )

  await obsidionWallet.setAccounts([obsidionDeployerFPC])

  console.log("obsidionDeployerFPC", obsidionDeployerFPC.getAddress().toString())
  return {
    obsidionDeployerFPC,
    obsidionDeployerFPCSigningKey: signingKey,
  }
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
