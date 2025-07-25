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
  ContractArtifact,
} from "@aztec/aztec.js"
import { parseUnits } from "viem"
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
  TESTNET_TIMEOUT,
  AccountEscrowContract,
  FEE_MULTIPLIER,
  ContractService,
} from "@obsidion/sdk"
import dotenv from "dotenv"
import { computeArtifactHash, computePartialAddress } from "@aztec/stdlib/contract"
import { type ExtendedViemWalletClient } from "@aztec/ethereum"
dotenv.config()

const newVersion = "0.0.2"
const artifactRegistryURL = "https://registry.obsidion.xyz/artifacts"

// todo: compute artifact hashes
// todo: upload artifacts to our server

type DeployContractOptions = {
  deployer?: AccountWallet
  l1Clients?: ExtendedViemWalletClient
  uploadArtifacts?: boolean
}

type ContractAddressByNetwork = {
  testnet: string
  mainnet: string
}

type ContractAddressAndArtifactHash = {
  address: ContractAddressByNetwork
  artifactHash: string
}

type ContractInfo = {
  obsidionDeployerFPC: {
    address: ContractAddressByNetwork
    artifactHash: string
    signingKey: {
      testnet: string
      mainnet: string
    }
  }
  webauthnModule: ContractAddressAndArtifactHash
  devModule: ContractAddressAndArtifactHash
  emailRegistry: ContractAddressAndArtifactHash
  identityRegistry: ContractAddressAndArtifactHash
  USDC: ContractAddressAndArtifactHash
  DAI: ContractAddressAndArtifactHash
  ETH: ContractAddressAndArtifactHash
  tokenDripper: ContractAddressAndArtifactHash
  obsidionAccount: {
    artifactHash: string
  }
  accountEscrow: {
    artifactHash: string
  }
}

type ContractInfoByVersion = {
  [version: string]: ContractInfo
}

export async function deployContracts(
  pxe: PXE,
  aztecNode: AztecNode,
  l1RpcUrl: string,
  networkName: string,
  options?: DeployContractOptions,
) {
  const pxeInfo = await pxe.getPXEInfo()
  console.log("PXE info:", pxeInfo)

  const nodeInfo = await pxe.getNodeInfo()
  console.log("Node info:", nodeInfo)

  const contractService = ContractService.getInstance(aztecNode, pxe, networkName as any, {
    useHardcodedArtifact: true,
    useLocalArtifactForToken: false,
  })

  // get artifacts
  const webauthnModuleArtifact = await contractService.getArtifactForContract("webauthnModule")
  const devModuleArtifact = await contractService.getArtifactForContract("devModule")
  const escrowArtifact = await contractService.getArtifactForContract("accountEscrow")
  const obsidionAccountArtifact = await contractService.getArtifactForContract("obsidionAccount")
  const obsidionDeployerFPCArtifact = await contractService.getArtifactForContract(
    "obsidionDeployerFPC",
  )
  const emailRegistryArtifact = await contractService.getArtifactForContract("emailRegistry")
  const identityRegistryArtifact = await contractService.getArtifactForContract("identityRegistry")

  try {
    console.log("Deploying contracts...")

    const feeJuiceDeployer = await createFeeJuiceDeployer(
      pxe,
      aztecNode,
      l1RpcUrl,
      networkName.includes("testnet"),
      {
        l1Clients: options?.l1Clients,
        deployer: options?.deployer,
      },
    )

    if (!feeJuiceDeployer) {
      throw new Error("FeeJuiceDeployer not found")
    }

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
    const webauthnModule = await WebauthnModuleContract.deploy(
      obsidionDeployerFPC,
      webauthnModuleArtifact,
    )
      .send({ fee })
      .wait({
        timeout,
      })
    const webauthnModuleAddress = webauthnModule.contract.address.toString() as string
    console.log("WebauthnModule deployed at:", webauthnModuleAddress)

    console.log("Deploying DevModule...")

    const devModule = await DevModuleContract.deploy(obsidionDeployerFPC, devModuleArtifact)
      .send({ fee })
      .wait({
        timeout,
      })
    const devModuleAddress = devModule.contract.address.toString() as string
    console.log("DevModule deployed at:", devModuleAddress)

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
      AztecAddress.ZERO,
      escrowArtifact,
    )

    console.log("checking escrow registration")
    await escrow.register({ skipClassRegistration: false })
    const instance = await escrow.getInstance()
    const partialAddress = await escrow.partialAddress
    if (!partialAddress) {
      throw new Error("Partial address is undefined")
    }
    await pxe.registerContract({ instance: instance, artifact: escrowArtifact })
    await pxe.registerAccount(secret, partialAddress)
    console.log("checking escrow send")
    await escrow.send({ fee: { paymentMethod: fee.paymentMethod } }).wait({
      timeout,
    })

    const tokenDripper = "0x0515cc4e5f58ebff5566873d125cd7d054976b07af1cdbb93c3217e27f7c324b"
    const tokenDripperInstance = await aztecNode.getContract(AztecAddress.fromString(tokenDripper))
    if (!tokenDripperInstance) {
      throw new Error("Token dripper contract not found")
    }
    const tokenDripperClass = await aztecNode.getContractClass(
      tokenDripperInstance.currentContractClassId,
    )
    if (!tokenDripperClass) {
      throw new Error("Token dripper class not found")
    }
    const tokenDripperArtifactHash = tokenDripperClass.artifactHash
    if (!tokenDripperArtifactHash) {
      throw new Error("Token dripper artifact hash not found")
    }

    const DAI = "0x0e681c896f114ed3c8e31eca23b5741b8f1c48895e636b916daee0ce4f18deb2"
    const ETH = "0x24055f7c76f7ffe12080e127a31ee44db6db733e458d3c3812dce620099520c2"
    const USDC = "0x0d08d064f85c5aeee7e6792d863ad6fbf4c4eae99c3d2fa784c02fbebd02dc5d"
    const tokenContractInstance = await aztecNode.getContract(AztecAddress.fromString(USDC))
    if (!tokenContractInstance) {
      throw new Error("Token contract not found")
    }
    const tokenClass = await aztecNode.getContractClass(
      tokenContractInstance.currentContractClassId,
    )
    if (!tokenClass) {
      throw new Error("Token class not found")
    }
    const tokenArtifactHash = tokenClass.artifactHash
    if (!tokenArtifactHash) {
      throw new Error("Token artifact hash not found")
    }

    // Compute artifact hashes for deployed contracts
    const webauthnModuleArtifactHash = await computeArtifactHash(webauthnModuleArtifact)
    const devModuleArtifactHash = await computeArtifactHash(devModuleArtifact)
    const escrowArtifactHash = await computeArtifactHash(escrowArtifact)

    // Get obsidionDeployerFPC artifact hash
    const obsidionDeployerFPCArtifactHash = await computeArtifactHash(obsidionDeployerFPCArtifact)

    // Get kernel account artifact hash - using a placeholder since it's not in the service
    const obsidionAccountArtifactHash = await computeArtifactHash(obsidionAccountArtifact)

    // compute artifact hashes for email registry and identity registry
    const emailRegistryArtifactHash = await computeArtifactHash(emailRegistryArtifact)
    const identityRegistryArtifactHash = await computeArtifactHash(identityRegistryArtifact)

    // Upload artifacts if option is enabled
    if (options?.uploadArtifacts) {
      console.log("Uploading artifacts to server...")
      try {
        await uploadArtifactsToServer(webauthnModuleArtifact)
        await uploadArtifactsToServer(devModuleArtifact)
        await uploadArtifactsToServer(escrowArtifact)
        await uploadArtifactsToServer(obsidionDeployerFPCArtifact)
        await uploadArtifactsToServer(obsidionAccountArtifact)
        await uploadArtifactsToServer(emailRegistryArtifact)
        await uploadArtifactsToServer(identityRegistryArtifact)
        console.log("All artifacts uploaded successfully")
      } catch (error) {
        console.error("Error uploading artifacts:", error)
      }
    }

    const contractInfo: ContractInfo = {
      obsidionDeployerFPC: {
        address: {
          testnet: obsidionDeployerFPC.getAddress().toString(),
          mainnet: "",
        },
        artifactHash: obsidionDeployerFPCArtifactHash.toString(),
        signingKey: {
          testnet: obsidionDeployerFPCSigningKey,
          mainnet: "",
        },
      },
      webauthnModule: {
        address: {
          testnet: webauthnModuleAddress,
          mainnet: "",
        },
        artifactHash: webauthnModuleArtifactHash.toString(),
      },
      devModule: {
        address: {
          testnet: devModuleAddress,
          mainnet: "",
        },
        artifactHash: devModuleArtifactHash.toString(),
      },
      emailRegistry: {
        address: {
          testnet: emailRegistryContract.address.toString(),
          mainnet: "",
        },
        artifactHash: "", // Email registry artifact hash would need to be computed from the service
      },
      identityRegistry: {
        address: {
          testnet: identityRegistryAddress,
          mainnet: "",
        },
        artifactHash: "", // Identity registry artifact hash would need to be computed from the service
      },
      USDC: {
        address: {
          testnet: USDC,
          mainnet: "",
        },
        artifactHash: tokenArtifactHash.toString(),
      },
      DAI: {
        address: {
          testnet: DAI,
          mainnet: "",
        },
        artifactHash: tokenArtifactHash.toString(),
      },
      ETH: {
        address: {
          testnet: ETH,
          mainnet: "",
        },
        artifactHash: tokenArtifactHash.toString(),
      },
      tokenDripper: {
        address: {
          testnet: tokenDripper,
          mainnet: "",
        },
        artifactHash: tokenDripperArtifactHash.toString(),
      },
      obsidionAccount: {
        artifactHash: obsidionAccountArtifactHash.toString(),
      },
      accountEscrow: {
        artifactHash: escrowArtifactHash.toString(),
      },
    }

    let existingDeployedAddress: ContractInfoByVersion = {}
    try {
      const existingContent = readFileSync("./address-registry/deployed-contracts.json", "utf8")
      existingDeployedAddress = JSON.parse(existingContent)
    } catch (error) {
      console.log(
        "No existing deployed-contracts.json found or error reading it. Creating new file.",
      )
    }
    // Merge with existing data
    const contractInfoByVersion: ContractInfoByVersion = {
      ...existingDeployedAddress,
      [newVersion]: contractInfo,
    }
    console.log("contractInfoByVersion:", contractInfoByVersion)
    writeFileSync(
      "./address-registry/deployed-contracts.json",
      JSON.stringify(contractInfoByVersion, null, 2),
    )

    console.log("Contract addresses written to deployed-contracts.json")
  } catch (error) {
    console.error("Error deploying contracts:", error)
  }
}

// deployContracts(pxe, L1_RPC_URL, NETWORK_NAME)

const getObsidionDeployerFPC = async (
  pxe: PXE,
  aztecNode: AztecNode,
  nodeUrl: string,
  networkName: string,
) => {
  // read from deployed-contracts.json
  const contractInfo = JSON.parse(
    readFileSync("./address-registry/deployed-contracts.json", "utf8"),
  )
  console.log("contractInfo", contractInfo)
  const signingKey = contractInfo[networkName].obsidionDeployerFPCSigningKey
  const obsidionDeployerFPCAddress = AztecAddress.fromString(
    contractInfo[networkName].obsidionDeployerFPC,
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
        // new ObsidionDeployerFPCContractService(GrumpkinScalar.fromString(signingKey), aztecNode),
        await ObsidionDeployerFPCContractClass.create(
          GrumpkinScalar.fromString(signingKey),
          aztecNode,
        ),
        contract.salt,
      )
    ).getWallet()

    await pxe.registerAccount(
      Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
      await computePartialAddress(contract),
    )
    const obsidionDeployerFPCArtifact = await ContractService.getInstance().getArtifactForContract(
      "obsidionDeployerFPC",
    )
    await pxe.registerContract({
      instance: contract,
      artifact: obsidionDeployerFPCArtifact,
    })
  }
  console.log("obsidionDeployerFPC", obsidionDeployerFPC.getAddress().toString())
  return obsidionDeployerFPC
}

async function uploadArtifactsToServer(artifact: ContractArtifact) {
  const response = await request({
    method: "POST",
    url: artifactRegistryURL,
    body: artifact,
  })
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
