import { useEffect, useState } from "react"
import {
  AddressStorage,
  NetworkStorage,
  LastJwkIdUpdateStorage,
  registerContractFromObsidionPXE,
  NETWORK,
  DEFAULT_SANDBOX_NAME,
  DEFAULT_TESTNET_NAME,
} from "src/backend"
import { useNetworkContext } from "src/contexts"
import {
  createFeeJuiceDeployer,
  getSponsoredFPCAddress,
  PayToEmailService,
  TokenTransactionService,
  ContractService,
} from "@obsidion/kernel"
import { useEmail, useIdentityRegistry } from "src/hooks"
import { getObsidionDeployer, getPaymentOptions } from "src/utils"

function InitializeAppContent({ children }: { children: React.ReactNode }) {
  const { pxe, aztecNode, networkStatus, currentNetwork, setIsPXESynched } = useNetworkContext()
  const [isFeeJuiceInitialized, setIsFeeJuiceInitialized] = useState(false)
  const [isEmailRegistryInitialized, setIsEmailRegistryInitialized] = useState(false)
  const [isBurnerContractInitialized, setIsBurnerContractInitialized] = useState(false)
  const [isIdentityRegistryInitialized, setIsIdentityRegistryInitialized] = useState(false)
  const [isNetworkChecked, setIsNetworkChecked] = useState(false)
  const [isContractServiceInitialized, setIsContractServiceInitialized] = useState(false)
  const [error, setError] = useState<string>()
  const { emailRegistryService } = useEmail(isFeeJuiceInitialized === false)
  const { identityRegistryService } = useIdentityRegistry(isFeeJuiceInitialized === false)

  // Initialize contract service based on network type
  useEffect(() => {
    const initializeContractService = async () => {
      if (!pxe || !aztecNode || isContractServiceInitialized) return

      try {
        const network = await NetworkStorage.getNetwork()
        console.log("network: ", network)

        // In sandbox mode, we don't need to register the obsidion deployer account
        // as we use sponsoredFPC instead
        const contractService = ContractService.getInstance(aztecNode, pxe, "sandbox")
        await contractService.setActiveNetwork("sandbox")

        setIsContractServiceInitialized(true)
        console.log("Contract service initialized with network: sandbox")
      } catch (err) {
        console.error("Failed to initialize contract service:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize contract service")
      }
    }

    initializeContractService()
  }, [pxe, aztecNode, isContractServiceInitialized])

  // Purpose of this is to initialise the app for local development to deploy the fee juice and and associated accounts to the sandbox/ environment.
  // Check if we're in local development

  useEffect(() => {
    const initializeAppIfTestnet = async () => {
      if (!pxe || !aztecNode || !isContractServiceInitialized) return

      try {
        let network = await NetworkStorage.getNetwork()

        if (network.fetchContracts && !network.isInitialized) {
          await registerContractFromObsidionPXE(pxe, aztecNode, network)
          setIsPXESynched(true)

          network.isInitialized = true
          NetworkStorage.updateNetwork(network.name, network)

          setIsFeeJuiceInitialized(true)
          setIsEmailRegistryInitialized(true)
          setIsIdentityRegistryInitialized(true)
        } else {
          setIsPXESynched(true)
        }
        setIsNetworkChecked(true)
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
        setIsNetworkChecked(true)
      }
    }
    initializeAppIfTestnet()
  }, [pxe, aztecNode, isContractServiceInitialized])

  useEffect(() => {
    const updateSandbox = async () => {
      if (
        isNetworkChecked &&
        isEmailRegistryInitialized &&
        isIdentityRegistryInitialized &&
        isFeeJuiceInitialized &&
        currentNetwork
      ) {
        let network = currentNetwork
        if (network.type === NETWORK.SANDBOX && !network.isInitialized) {
          // double check
          const obsidionDeployerFPC = await AddressStorage.getObsidionDeployerFPC()
          if (!obsidionDeployerFPC) {
            console.log("obsidionDeployerFPC not found, skipping...")
            return
          }

          network.isInitialized = true
          await NetworkStorage.updateNetwork(currentNetwork.name, network)
        }
      }
    }
    updateSandbox()
  }, [
    isNetworkChecked,
    isEmailRegistryInitialized,
    isIdentityRegistryInitialized,
    isFeeJuiceInitialized,
    currentNetwork,
  ])

  // Purpose of this is to initialise the app for local development to deploy the fee juice and and associated accounts to the sandbox/ environment.
  // Check if we're in local development

  useEffect(() => {
    const initializeFPC = async () => {
      if (!pxe || !aztecNode || !isNetworkChecked) return

      try {
        // fetch address regardless of whether we're in prod or not
        // if undefined, initialize everything
        const storedFpcAddress = await AddressStorage.getFpcAddress()
        console.log("storedFpcAddress: ", storedFpcAddress)

        const network = NetworkStorage.getNetworkSync()

        if (!storedFpcAddress) {
          console.log("Deploying new FeeJuice contract...")
          const sponsoredFPCAddress = await getSponsoredFPCAddress()
          console.log("sponsoredFPCAddress", sponsoredFPCAddress)

          const sponsoredFPCContract = await aztecNode.getContract(sponsoredFPCAddress)
          console.log("sponsoredFPCContract", sponsoredFPCContract)

          if (!sponsoredFPCContract) {
            console.log("Sponsored FPC contract not found, skipping...")
            return
          }

          await pxe.registerContract({
            instance: sponsoredFPCContract,
            artifact: (
              await import("@aztec/noir-contracts.js/SponsoredFPC")
            ).SponsoredFPCContractArtifact,
          })

          const feeJuicedeployer = await createFeeJuiceDeployer(
            pxe,
            aztecNode,
            network.l1RpcUrl,
            network.type === NETWORK.TESTNET,
            {},
          )
          const { feeJuiceContract, obsidionDeployerFPC, obsidionDeployerFPCSigningKey } =
            await feeJuicedeployer.setup()

          await AddressStorage.setFpcAddress(obsidionDeployerFPC.getAddress().toString())
          await AddressStorage.setObsidionAccount(
            obsidionDeployerFPC.getAddress().toString(),
            obsidionDeployerFPCSigningKey,
          )

          console.log("Deployment complete, setting contract in context:", {
            fpcAddress: obsidionDeployerFPC.getAddress().toString(),
            contractAddress: feeJuiceContract.address.toString(),
            obsidionAddress: obsidionDeployerFPC.getAddress().toString(),
          })

          setIsFeeJuiceInitialized(true)
        } else {
          setIsFeeJuiceInitialized(true)
        }
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isFeeJuiceInitialized && isNetworkChecked) {
      initializeFPC()
    }
  }, [pxe, aztecNode, isFeeJuiceInitialized, isNetworkChecked])

  useEffect(() => {
    const initializeIdentityRegistry = async () => {
      if (!isFeeJuiceInitialized) return

      try {
        const storedIdentityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()

        console.log("storedIdentityRegistryAddress: ", storedIdentityRegistryAddress?.toString())

        if (!storedIdentityRegistryAddress) {
          console.log("Deploying new Identity Registry contract...")

          if (!identityRegistryService) return

          const identityRegistry = await identityRegistryService.deployIdentityRegistry()

          if (!identityRegistry) return

          // Save the newly deployed address to storage
          const identityRegistryAddress = identityRegistry.address.toString()
          console.log("Identity Registry deployment complete. Address:", identityRegistryAddress)
          await AddressStorage.setIdentityRegistryAddress(identityRegistryAddress)
          console.log("Identity Registry address saved to storage successfully")

          // Register the address with ContractService
          try {
            const contractService = ContractService.getInstance()
            contractService.registerLocalContract("identityRegistry", identityRegistry.address)
            console.log("Identity Registry address registered with ContractService")
          } catch (error) {
            console.warn("Failed to register Identity Registry with ContractService:", error)
          }

          setIsIdentityRegistryInitialized(true)
        } else {
          setIsIdentityRegistryInitialized(true)
        }
      } catch (err) {
        console.error("Identity Registry initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isIdentityRegistryInitialized) {
      initializeIdentityRegistry()
    }
  }, [isIdentityRegistryInitialized, identityRegistryService, isFeeJuiceInitialized])

  useEffect(() => {
    const initializeEmail = async () => {
      if (!isFeeJuiceInitialized || !isNetworkChecked) return

      try {
        const storedEmailRegistryAddress = await AddressStorage.getEmailRegistryAddress()
        console.log("storedEmailRegistryAddress: ", storedEmailRegistryAddress?.toString())

        if (!storedEmailRegistryAddress) {
          console.log("Deploying new Email Registry contract...")

          if (!emailRegistryService) return

          const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize()
          await LastJwkIdUpdateStorage.setLastJwkIdUpdateCheck(Date.now())

          const emailRegistryAddress = emailRegistry.address.toString()
          console.log("Email Registry deployment complete:", emailRegistryAddress)
          await AddressStorage.setEmailRegistryAddress(emailRegistryAddress)

          // Register the address with ContractService
          try {
            const contractService = ContractService.getInstance()
            contractService.registerLocalContract("emailRegistry", emailRegistry.address)
            console.log("Email Registry address registered with ContractService")
          } catch (error) {
            console.warn("Failed to register Email Registry with ContractService:", error)
          }

          setIsEmailRegistryInitialized(true)
        } else {
          setIsEmailRegistryInitialized(true)
        }
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isEmailRegistryInitialized && isNetworkChecked) {
      initializeEmail()
    }
  }, [isEmailRegistryInitialized, emailRegistryService, isFeeJuiceInitialized, isNetworkChecked])

  useEffect(() => {
    const initializeBurnerAccount = async () => {
      if (!pxe || !isFeeJuiceInitialized || !isNetworkChecked || !aztecNode) return

      try {
        const storedBurnerInitialization = await AddressStorage.isBurnerInitialized()

        if (storedBurnerInitialization === false) {
          console.log("deploying burner contract")

          // Use PayToEmailService to create a dummy/burner email payment
          // This is just to have the contract class initialized
          const admin = await getObsidionDeployer(pxe, aztecNode)
          const paymentMethod = await getPaymentOptions(pxe)
          console.log("paymentMethod: ", paymentMethod)

          //need new tokenServiec for this
          const tokenService = new TokenTransactionService(pxe, aztecNode, admin, "USDC")

          // Use PayToEmailService to deploy the escrow contract
          const payToEmailService = new PayToEmailService(
            admin,
            aztecNode,
            pxe,
            "USDC",
            tokenService,
          )
          await payToEmailService.initializeBurnerAccount(admin, pxe, paymentMethod)

          await AddressStorage.setBurnerInitialized()
          setIsBurnerContractInitialized(true)
        } else {
          setIsBurnerContractInitialized(true)
        }
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isBurnerContractInitialized) {
      initializeBurnerAccount()
    }
  }, [pxe, aztecNode, isFeeJuiceInitialized, isBurnerContractInitialized, isNetworkChecked])

  const handleSwitchNetwork = async () => {
    const network = await NetworkStorage.getNetwork()
    if (network.type === NETWORK.TESTNET) {
      await NetworkStorage.switchNetwork(DEFAULT_SANDBOX_NAME)
    } else {
      await NetworkStorage.switchNetwork(DEFAULT_TESTNET_NAME)
    }
    window.location.reload()
  }
  if (error) {
    return <div>Error initializing app: {error}</div>
  }

  if (
    currentNetwork &&
    currentNetwork?.type == NETWORK.SANDBOX &&
    !currentNetwork.isInitialized &&
    (!isFeeJuiceInitialized ||
      !isEmailRegistryInitialized ||
      !isIdentityRegistryInitialized ||
      !isBurnerContractInitialized)
  ) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-white dark:bg-black">
        <div className="flex flex-col items-center justify-center space-y-8">
          {networkStatus === "unstable" ? (
            <>
              <h3 className="text-2xl font-bold text-black dark:text-white">
                PXE might be down. Please check the status of{" "}
                {currentNetwork && currentNetwork.type}.
              </h3>

              <button
                className="text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap px-4 py-2 text-sm font-medium"
                onClick={handleSwitchNetwork}
              >
                Switch Network to{" "}
                {currentNetwork && currentNetwork.type === NETWORK.TESTNET
                  ? NETWORK.SANDBOX
                  : NETWORK.TESTNET}
              </button>
            </>
          ) : (
            <>
              <div className="flex flex-col items-center justify-center space-y-4">
                <h2 className="text-2xl font-bold text-black dark:text-white">
                  Initializing Obsidion...
                </h2>
                <p className="text-black dark:text-white text-center">
                  Setting up fee payment infra and bridging Fee Juice. This may take a few
                  minutes...
                </p>
              </div>
              <div className="animate-spin rounded-full h-20 w-20 border-b-2 border-black dark:border-purple-500" />
            </>
          )}
        </div>
      </div>
    )
  }

  return children
}

export function InitializeApp({ children }: { children: React.ReactNode }) {
  return <InitializeAppContent>{children}</InitializeAppContent>
}
