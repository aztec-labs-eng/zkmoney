/**
 * Script to initialize all contracts for Sandbox environment
 *
 * This script deploys all necessary contracts using the FeeWallet (ObsidionDeployerFPC):
 * - Email Registry
 * - Identity Registry
 * - Burner Account (for PayToEmail)
 * - Faucet Tokens (WETH, DAI, USDC)
 * - Token Dripper
 * - Authenticator Modules (WebAuthn, DevMode)
 *
 * Usage:
 *   pnpm initialize:sandbox
 *
 * This should be run once per sandbox instance to set up all infrastructure.
 * The wallet app will then only need to register these contracts, not deploy them.
 */

// add the env variable of the backend and the google client id to the .env file, / before running the script

import { FeeWallet, getSponsoredFPCInstance } from "@obsidion/sdk"
import {
  EmailRegistryService,
  IdentityRegistryService,
  TokenService,
  PayToEmailService,
  DEFAULT_CONTRACTS,
  MYSC_CONTRACTS_DATA,
  WebauthnModuleContract,
  DevModuleContract,
} from "@obsidion/sdk"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { BlockNumber } from "@aztec/foundation/branded-types"

const DEFAULT_FEE_JUICE_AMOUNT = 1000000000000000000000n
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || ""
const BACKEND_URL = process.env.BACKEND_URL || "https://registry.obsidion.xyz/email"

const faucetAssets = [
  { name: "Wrapped Ethereum", symbol: "WETH", decimals: 18, amount: "1" },
  { name: "DAI Stablecoin", symbol: "DAI", decimals: 9, amount: "1000" },
  { name: "USD Coin", symbol: "USDC", decimals: 6, amount: "1000" },
]

async function main() {
  console.log("🚀 Starting Sandbox initialization...")

  // 1. Initialize FeeWallet
  console.log("\n📦 Step 1: Initializing FeeWallet...")
  const feeWallet = FeeWallet.getInstance()
  await feeWallet.initialize()

  const wallet = feeWallet.getWallet()
  const contractService = feeWallet.getContractService()

  // Register sponsored FPC to advance blocks during deployment
  const sponsoredFPC = await getSponsoredFPCInstance()
  await wallet.pxe.registerContract({
    instance: sponsoredFPC,
    artifact: SponsoredFPCContractArtifact,
  })

  // Deploy the FeeWallet account with fee juice
  console.log("🌉 Bridging fee juice and deploying FeeWallet account...")
  await feeWallet.getFeeJuiceAndDeploy(
    DEFAULT_FEE_JUICE_AMOUNT,
    true, // test mode
    feeWallet.getDeployerAccount(),
  )
  console.log("✅ FeeWallet account deployed")

  // Deploy the sponsored FPC
  console.log("📦 Deploying Sponsored FPC...")
  await feeWallet.getFPCService()?.deploySponsoredFPC(feeWallet.getDeployerAccount().getAddress())
  console.log("✅ Sponsored FPC deployed")

  // Load up the sponsored FPC with fee juice
  console.log("💰 Funding Sponsored FPC with fee juice...")
  await feeWallet.topSponsoredFPCWithFeeJuice(DEFAULT_FEE_JUICE_AMOUNT, true)
  await feeWallet.topSponsoredFPCWithFeeJuice(DEFAULT_FEE_JUICE_AMOUNT, true)
  console.log("✅ Sponsored FPC funded")

  // 2. Deploy ObsidionDeployerFPC account (if not already deployed)

  let feeAccount = feeWallet.getDeployerAccount()

  // 3. Deploy Email Registry
  console.log("\n📦 Step 3: Deploying Email Registry...")

  const storedEmailRegistryAddress = await contractService.getContractAddress(
    DEFAULT_CONTRACTS.emailRegistry,
  )

  if (!storedEmailRegistryAddress) {
    if (!GOOGLE_CLIENT_ID || !BACKEND_URL) {
      throw new Error("GOOGLE_CLIENT_ID or BACKEND_URL is not set")
    }

    const networkId = (await (await wallet.node.getBlock(BlockNumber(1)))?.hash())?.toString() || ""

    const emailRegistryService = new EmailRegistryService(
      wallet,
      feeAccount,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkId,
    )

    const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize()
    await contractService.setContractAddress(DEFAULT_CONTRACTS.emailRegistry, emailRegistry.address)

    console.log("✅ Email Registry deployed at:", emailRegistry.address.toString())
  } else {
    console.log("Email Registry already deployed at:", storedEmailRegistryAddress.toString())
  }

  // 4. Deploy Identity Registry
  console.log("\n📦 Step 4: Deploying Identity Registry...")

  const storedIdentityRegistryAddress = await contractService.getContractAddress(
    DEFAULT_CONTRACTS.identityRegistry,
  )

  if (!storedIdentityRegistryAddress) {
    const identityRegistryService = new IdentityRegistryService(wallet, feeAccount)
    const identityRegistry = await identityRegistryService.deployIdentityRegistry()
    await contractService.setContractAddress(
      DEFAULT_CONTRACTS.identityRegistry,
      identityRegistry.address,
    )

    console.log("Identity Registry deployed at:", identityRegistry.address.toString())
  } else {
    console.log("Identity Registry already deployed at:", storedIdentityRegistryAddress.toString())
  }

  // 5. Deploy Burner Account for PayToEmail
  console.log("\n Step 5: Deploying Burner Account...")

  const myscContractData = await contractService.getMyscContractData(
    MYSC_CONTRACTS_DATA.burnerContract,
  )

  if (myscContractData === false) {
    const tokenService = await TokenService.create(wallet, feeAccount)
    const payToEmailService = new PayToEmailService(wallet, feeAccount, wallet.node, tokenService)

    const paymentMethod = await wallet.getDefaultPaymentOptions(feeAccount.getAddress())
    await payToEmailService.initializeBurnerAccount(feeAccount, paymentMethod)
    await contractService.setMyscContractData(MYSC_CONTRACTS_DATA.burnerContract, true)

    console.log(" Burner Account initialized")
  } else {
    console.log("Burner Account already initialized")
  }

  //payment method for the sponsored FPC

  // 6. Deploy Faucet Tokens (WETH, DAI, USDC) and Dripper
  console.log("\n Step 6: Deploying Faucet Tokens...")

  const storedDripperAddress = await contractService.getContractAddress(
    DEFAULT_CONTRACTS.tokenDripper,
  )
  const storedDAIAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.DAI)
  const storedUSDCAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC)
  const storedETHAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.WETH)

  if (!storedDripperAddress || !storedUSDCAddress || !storedDAIAddress || !storedETHAddress) {
    const tokenService = await TokenService.create(wallet, feeAccount)

    if (!storedDripperAddress) {
      console.log("Deploying Token Dripper...")
      await tokenService.deployDripper(feeAccount)
      console.log("Token Dripper deployed")
    }

    if (!storedUSDCAddress) {
      console.log("Deploying USDC...")
      const token = faucetAssets[2]
      await tokenService.deployToken(
        token.name,
        token.symbol,
        token.decimals,
        undefined,
        feeAccount,
      )

      const usdcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC)
      if (usdcAddress) {
        const usdcInstance = await wallet.pxe.getContractInstance(usdcAddress)
        console.log(
          "USDC deployed - Contract Class ID:",
          usdcInstance?.originalContractClassId.toString(),
        )
      }
    }

    if (!storedDAIAddress) {
      console.log("Deploying DAI...")
      const token = faucetAssets[1]
      await tokenService.deployToken(
        token.name,
        token.symbol,
        token.decimals,
        undefined,
        feeAccount,
      )

      const daiAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.DAI)
      if (daiAddress) {
        const daiInstance = await wallet.pxe.getContractInstance(daiAddress)
        console.log(
          " DAI deployed - Contract Class ID:",
          daiInstance?.originalContractClassId.toString(),
        )
      }
    }

    if (!storedETHAddress) {
      console.log("Deploying WETH...")
      const token = faucetAssets[0]
      await tokenService.deployToken(
        token.name,
        token.symbol,
        token.decimals,
        undefined,
        feeAccount,
      )

      const wethAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.WETH)
      if (wethAddress) {
        const wethInstance = await wallet.pxe.getContractInstance(wethAddress)
        console.log(
          "WETH deployed - Contract Class ID:",
          wethInstance?.originalContractClassId.toString(),
        )
      }
    }
  } else {
    console.log("Faucet tokens already deployed")
  }

  // 7. Deploy Authenticator Modules
  console.log("\n📦 Step 7: Deploying Authenticator Modules...")

  const storedWebauthnModuleAddress = await contractService.getContractAddress(
    DEFAULT_CONTRACTS.webauthnModule,
  )
  const storedDevModuleAddress = await contractService.getContractAddress(
    DEFAULT_CONTRACTS.devModule,
  )

  if (!storedWebauthnModuleAddress) {
    console.log("Deploying WebAuthn Module...")
    const webauthnModuleArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.webauthnModule,
    )
    const webauthnModule = await WebauthnModuleContract.deploy(wallet, webauthnModuleArtifact)
      .send({ from: feeAccount.getAddress() })
      .wait()

    await contractService.setContractAddress(
      DEFAULT_CONTRACTS.webauthnModule,
      webauthnModule.contract.address,
    )
    console.log("✅ WebAuthn Module deployed at:", webauthnModule.contract.address.toString())
  } else {
    console.log("WebAuthn Module already deployed at:", storedWebauthnModuleAddress.toString())
  }

  if (!storedDevModuleAddress) {
    console.log("Deploying DevMode Module...")
    const devModuleArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.devModule,
    )
    const devModule = await DevModuleContract.deploy(wallet, devModuleArtifact)
      .send({ from: feeAccount.getAddress() })
      .wait()

    await contractService.setContractAddress(
      DEFAULT_CONTRACTS.devModule,
      devModule.contract.address,
    )
    console.log("✅ DevMode Module deployed at:", devModule.contract.address.toString())
  } else {
    console.log("DevMode Module already deployed at:", storedDevModuleAddress.toString())
  }

  // Write deployed addresses to main registry AND backwards-compatible file
  const deployedAddresses = {
    obsidionDeployerFPC: feeAccount.getAddress().toString(),
    sponsorFPC:
      (await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC))?.toString() || "",
    emailRegistry:
      (await contractService.getContractAddress(DEFAULT_CONTRACTS.emailRegistry))?.toString() || "",
    identityRegistry:
      (await contractService.getContractAddress(DEFAULT_CONTRACTS.identityRegistry))?.toString() ||
      "",
    WETH: (await contractService.getContractAddress(DEFAULT_CONTRACTS.WETH))?.toString() || "",
    DAI: (await contractService.getContractAddress(DEFAULT_CONTRACTS.DAI))?.toString() || "",
    USDC: (await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC))?.toString() || "",
    tokenDripper:
      (await contractService.getContractAddress(DEFAULT_CONTRACTS.tokenDripper))?.toString() || "",
    webauthnModule:
      (await contractService.getContractAddress(DEFAULT_CONTRACTS.webauthnModule))?.toString() ||
      "",
    devModule:
      (await contractService.getContractAddress(DEFAULT_CONTRACTS.devModule))?.toString() || "",
  }

  const fs = await import("fs/promises")
  const path = await import("path")
  const url = await import("url")
  const { computeArtifactHash } = await import("@aztec/stdlib/contract")

  const __dirname = path.dirname(url.fileURLToPath(import.meta.url))

  // 1. Write to backwards-compatible file for ContractService
  const sandboxFilePath = path.join(
    __dirname,
    "../../../aztec-contracts/src/services/contractService/deployed-contracts-sandbox.json",
  )
  await fs.writeFile(sandboxFilePath, JSON.stringify(deployedAddresses, null, 2))
  console.log(`\n📝 Deployed addresses saved to: ${sandboxFilePath}`)

  // 2. Update main registry with sandbox addresses and artifact hashes
  const registryPath = path.join(__dirname, "../../address-registry/deployed-contracts.json")
  const registryContent = await fs.readFile(registryPath, "utf8")
  const registry = JSON.parse(registryContent)

  const version = await contractService.getVersion()

  // Get artifact hashes for all deployed contracts
  const webauthnArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.webauthnModule,
  )
  const devArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.devModule)
  const emailRegistryArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.emailRegistry,
  )
  const identityRegistryArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.identityRegistry,
  )
  const usdcArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
  const daiArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.DAI)
  const wethArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.WETH)
  const dripperArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.tokenDripper,
  )
  const obsidionDeployerFPCArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionDeployerFPC,
  )
  const sponsorFPCArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.sponsorFPC,
  )

  // Ensure version exists in registry
  if (!registry[version]) {
    registry[version] = {}
  }

  // Helper to update contract in registry
  const updateContract = async (name: string, address: string, artifact: any) => {
    if (!registry[version][name]) {
      registry[version][name] = {
        address: { testnet: "", mainnet: "", sandbox: "" },
        artifactHash: "",
      }
    }
    registry[version][name].address.sandbox = address
    registry[version][name].artifactHash = (await computeArtifactHash(artifact)).toString()
  }

  // Update all contracts
  await updateContract(
    "obsidionDeployerFPC",
    deployedAddresses.obsidionDeployerFPC,
    obsidionDeployerFPCArtifact,
  )
  await updateContract("sponsorFPC", deployedAddresses.sponsorFPC, sponsorFPCArtifact)
  await updateContract("webauthnModule", deployedAddresses.webauthnModule, webauthnArtifact)
  await updateContract("devModule", deployedAddresses.devModule, devArtifact)
  await updateContract("emailRegistry", deployedAddresses.emailRegistry, emailRegistryArtifact)
  await updateContract(
    "identityRegistry",
    deployedAddresses.identityRegistry,
    identityRegistryArtifact,
  )
  await updateContract("USDC", deployedAddresses.USDC, usdcArtifact)
  await updateContract("DAI", deployedAddresses.DAI, daiArtifact)
  await updateContract("WETH", deployedAddresses.WETH, wethArtifact)
  await updateContract("tokenDripper", deployedAddresses.tokenDripper, dripperArtifact)

  // Update artifact-only contracts (these are optional, skip if artifacts not available)
  try {
    const obsidionAccountArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.obsidionAccount,
    )
    if (!registry[version].obsidionAccount) {
      registry[version].obsidionAccount = { artifactHash: "" }
    }
    registry[version].obsidionAccount.artifactHash = (
      await computeArtifactHash(obsidionAccountArtifact)
    ).toString()
    console.log(`  - Updated obsidionAccount artifact hash`)
  } catch (error) {
    console.log(`  - Skipping obsidionAccount artifact hash (artifact not available)`)
  }

  try {
    const escrowArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.accountEscrow,
    )
    if (!registry[version].accountEscrow) {
      registry[version].accountEscrow = { artifactHash: "" }
    }
    registry[version].accountEscrow.artifactHash = (
      await computeArtifactHash(escrowArtifact)
    ).toString()
    console.log(`  - Updated accountEscrow artifact hash`)
  } catch (error) {
    console.log(`  - Skipping accountEscrow artifact hash (artifact not available)`)
  }

  // Write updated registry
  await fs.writeFile(registryPath, JSON.stringify(registry, null, 2))
  console.log(`\n📝 Main registry updated at: ${registryPath}`)
  console.log(`   Version: ${version}`)
  console.log(`   Network: sandbox`)

  console.log("\n Sandbox initialization complete!")
  console.log("\n Summary:")
  console.log("  - ObsidionDeployerFPC:", deployedAddresses.obsidionDeployerFPC)
  console.log("  - Sponsor FPC:", deployedAddresses.sponsorFPC)
  console.log("  - Email Registry:", deployedAddresses.emailRegistry)
  console.log("  - Identity Registry:", deployedAddresses.identityRegistry)
  console.log("  - WETH:", deployedAddresses.WETH)
  console.log("  - DAI:", deployedAddresses.DAI)
  console.log("  - USDC:", deployedAddresses.USDC)
  console.log("  - Token Dripper:", deployedAddresses.tokenDripper)
  console.log("  - WebAuthn Module:", deployedAddresses.webauthnModule)
  console.log("  - DevMode Module:", deployedAddresses.devModule)

  process.exit(0)
}

main().catch((error) => {
  console.error("❌ Error initializing sandbox:", error)
  process.exit(1)
})
