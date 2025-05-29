import { useEffect, useState } from "react"
import {
  NetworkStorage,
  LastJwkIdUpdateStorage,
  NETWORK,
  DEFAULT_SANDBOX_NAME,
  DEFAULT_TESTNET_NAME,
} from "src/backend"
import { useNetworkContext, useObsidionDeployerContext } from "src/contexts"
import {
  createFeeJuiceDeployer,
  getSponsoredFPCAddress,
  PayToEmailService,
  TokenTransactionService,
  ContractService,
  getPaymentOptions,
} from "@obsidion/kernel"
import { useEmail, useIdentityRegistry } from "src/hooks"
import { DripperContract } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Dripper"

function InitializeAppContent({ children }: { children: React.ReactNode }) {
  const { pxe, aztecNode, networkStatus, currentNetwork, setIsPXESynched } = useNetworkContext()
  const [isFeeJuiceInitialized, setIsFeeJuiceInitialized] = useState(false)
  const [isEmailRegistryInitialized, setIsEmailRegistryInitialized] = useState(false)
  const [isBurnerContractInitialized, setIsBurnerContractInitialized] = useState(false)
  const [isIdentityRegistryInitialized, setIsIdentityRegistryInitialized] = useState(false)
  const [isDripperInitialized, setIsDripperInitialized] = useState(false)
  const [isNetworkChecked, setIsNetworkChecked] = useState(false)
  const [contractService, setContractService] = useState<ContractService | null>(null)
  const [error, setError] = useState<string>()
  const { obsidionDeployer, setObsidionDeployer } = useObsidionDeployerContext()
  const { emailRegistryService } = useEmail()
  const { identityRegistryService } = useIdentityRegistry()

  // Purpose of this is to initialise the app for local development to deploy the fee juice and and associated accounts to the sandbox/ environment.
  // Check if we're in local development

  useEffect(() => {
    const initializeAppIfTestnet = async () => {
      if (!pxe || !aztecNode) return

      try {
        let network = await NetworkStorage.getNetwork()

        console.log("initializing contract service: ", network)
        setContractService(ContractService.getInstance(aztecNode, pxe, network.type as any))
        console.log("contract service: ", contractService)

        if (network.fetchContracts && !network.isInitialized) {
          // await registerContractFromObsidionPXE(pxe, aztecNode, network)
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
  }, [pxe, aztecNode])

  useEffect(() => {
    const updateSandbox = async () => {
      if (
        isNetworkChecked &&
        isEmailRegistryInitialized &&
        isIdentityRegistryInitialized &&
        isFeeJuiceInitialized &&
        currentNetwork &&
        contractService
      ) {
        let network = currentNetwork
        if (network.type === NETWORK.SANDBOX && !network.isInitialized) {
          // double check
          const obsidionDeployerFPC = await contractService.getContractAddress(
            "obsidionDeployerFPC",
          )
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
    const initializeObsidionDeployerFPC = async () => {
      if (!pxe || !aztecNode || !isNetworkChecked || !contractService) return

      try {
        // fetch address regardless of whether we're in prod or not
        // if undefined, initialize everything
        const storedFpcAddress = await contractService.getContractAddress("obsidionDeployerFPC")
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

          contractService.setContractAddress(
            "obsidionDeployerFPC",
            obsidionDeployerFPC.getAddress(),
          )
          contractService.setMyscContractData(
            "obsidionDeployerFPCSigningKey",
            obsidionDeployerFPCSigningKey,
          )
          contractService.setMyscContractData("burnerContract", false)
          setObsidionDeployer(obsidionDeployerFPC)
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
      initializeObsidionDeployerFPC()
    }
  }, [pxe, aztecNode, isFeeJuiceInitialized, isNetworkChecked])

  useEffect(() => {
    const initializeIdentityRegistry = async () => {
      if (!isNetworkChecked || !contractService || !identityRegistryService) return

      try {
        const storedIdentityRegistryAddress = await contractService.getContractAddress(
          "identityRegistry",
        )

        console.log("storedIdentityRegistryAddress: ", storedIdentityRegistryAddress?.toString())

        if (!storedIdentityRegistryAddress) {
          console.log("Deploying new Identity Registry contract...")

          const identityRegistry = await identityRegistryService.deployIdentityRegistry()

          if (!identityRegistry) return

          // Save the newly deployed address to storage
          const identityRegistryAddress = identityRegistry.address.toString()
          console.log("Identity Registry deployment complete. Address:", identityRegistryAddress)
          contractService.setContractAddress("identityRegistry", identityRegistry.address)
          console.log("Identity Registry address saved to storage successfully")

          // Register the address with ContractService
          try {
            const contractService = ContractService.getInstance()
            contractService.setContractAddress("identityRegistry", identityRegistry.address)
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
  }, [isIdentityRegistryInitialized, identityRegistryService, isNetworkChecked, contractService])

  useEffect(() => {
    const initializeEmail = async () => {
      if (!isFeeJuiceInitialized || !isNetworkChecked || !contractService || !emailRegistryService)
        return

      try {
        const storedEmailRegistryAddress = await contractService.getContractAddress("emailRegistry")
        console.log("storedEmailRegistryAddress: ", storedEmailRegistryAddress?.toString())

        if (!storedEmailRegistryAddress) {
          console.log("Deploying new Email Registry contract...")

          const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize()
          await LastJwkIdUpdateStorage.setLastJwkIdUpdateCheck(Date.now())

          const emailRegistryAddress = emailRegistry.address.toString()
          console.log("Email Registry deployment complete:", emailRegistryAddress)
          contractService.setContractAddress("emailRegistry", emailRegistry.address)

          // Register the address with ContractService
          try {
            const contractService = ContractService.getInstance()
            contractService.setContractAddress("emailRegistry", emailRegistry.address)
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
  }, [isEmailRegistryInitialized, emailRegistryService, contractService, isNetworkChecked])

  useEffect(() => {
    const initializeBurnerAccount = async () => {
      if (
        !pxe ||
        !isFeeJuiceInitialized ||
        !isNetworkChecked ||
        !aztecNode ||
        !contractService ||
        !obsidionDeployer
      )
        return

      // patch
      if (NetworkStorage.isProd()) {
        setIsBurnerContractInitialized(true)
        return
      }

      try {
        const myscContractData = contractService.getMyscContractData("burnerContract")

        if (myscContractData === false) {
          console.log("deploying burner contract")

          // Use PayToEmailService to create a dummy/burner email payment
          // This is just to have the contract class initialized

          const paymentMethod = await getPaymentOptions(true)
          console.log("paymentMethod: ", paymentMethod)

          //need new tokenServiec for this
          const tokenService = new TokenTransactionService(pxe, aztecNode, obsidionDeployer, "USDC")

          // Use PayToEmailService to deploy the escrow contract
          const payToEmailService = new PayToEmailService(
            obsidionDeployer,
            aztecNode,
            pxe,
            "USDC",
            tokenService,
          )
          await payToEmailService.initializeBurnerAccount(obsidionDeployer, pxe, paymentMethod)

          contractService.setMyscContractData("burnerContract", true)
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
  }, [
    pxe,
    aztecNode,
    isBurnerContractInitialized,
    isNetworkChecked,
    contractService,
    obsidionDeployer,
  ])

  useEffect(() => {
    const initializeDripper = async () => {
      if (
        !pxe ||
        !aztecNode ||
        !isNetworkChecked ||
        !isFeeJuiceInitialized ||
        !contractService ||
        !obsidionDeployer
      )
        return

      try {
        const storedDripperAddress = await contractService.getContractAddress("tokenDripper")

        if (!storedDripperAddress) {
          console.log("Deploying new Dripper contract...")
          const options = await getPaymentOptions(true)
          const dripper = await DripperContract.deploy(obsidionDeployer).send(options).deployed()

          contractService.setContractAddress("tokenDripper", dripper.address)
          setIsDripperInitialized(true)
        } else {
          setIsDripperInitialized(true)
        }
      } catch (err) {
        console.error("Dripper initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isDripperInitialized) {
      initializeDripper()
    }
  }, [pxe, aztecNode, isNetworkChecked, isFeeJuiceInitialized, contractService, obsidionDeployer])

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
      !isBurnerContractInitialized ||
      !isDripperInitialized)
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
