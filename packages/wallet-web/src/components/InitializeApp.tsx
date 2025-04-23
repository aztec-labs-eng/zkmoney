import { useEffect, useState } from "react"
import {
  AddressStorage,
  NetworkStorage,
  DEFAULT_TESTNET_ID,
  LastJwkIdUpdateStorage,
  registerContractFromObsidionPXE,
  NETWORK,
  DEFAULT_SANDBOX_PXE_NAME,
  DEFAULT_TESTNET_PXE_NAME,
  DEFAULT_SANDBOX_PXE_NAME,
  DEFAULT_TESTNET_PXE_NAME,
} from "src/backend"
import { useNetworkContext } from "src/contexts"
import { AccountEscrowContract, createFeeJuiceDeployer, getSponsoredFeePaymentMethod, getSponsoredFPCAddress } from "@obsidion/kernel"
import { useEmail, useIdentityRegistry } from "src/hooks"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { AccountWallet, deriveKeys, Fr, Wallet } from "@aztec/aztec.js"
import { getObsidionDeployer } from "src/utils"

function InitializeAppContent({ children }: { children: React.ReactNode }) {
  const { pxe, aztecNode, networkStatus, currentNetwork } = useNetworkContext()
  const [isFeeJuiceInitialized, setIsFeeJuiceInitialized] = useState(false)
  const [isEmailRegistryInitialized, setIsEmailRegistryInitialized] = useState(false)
  const [isBurnerContractInitialized, setIsBurnerContractInitialized] = useState(false)
  const [isIdentityRegistryInitialized, setIsIdentityRegistryInitialized] = useState(false)
  const [isNetworkChecked, setIsNetworkChecked] = useState(false)
  const [error, setError] = useState<string>()
  const { emailRegistryService } = useEmail(!isFeeJuiceInitialized)
  const { identityRegistryService } = useIdentityRegistry(!isFeeJuiceInitialized)

  // Purpose of this is to initialise the app for local development to deploy the fee juice and and associated accounts to the sandbox/ environment.
  // Check if we're in local development

  useEffect(() => {
    const initializeAppIfTestnet = async () => {
      if (!pxe || !aztecNode) return

      try {
        let network = await NetworkStorage.getNetwork()
        if (network.type === NETWORK.TESTNET) {
          if (network.id === DEFAULT_TESTNET_ID && !network.isInitialized) {
            await registerContractFromObsidionPXE(pxe, aztecNode, network)
            network.isInitialized = true
            await NetworkStorage.updateNetwork(network.name, network)
          }

          setIsFeeJuiceInitialized(true)
          setIsEmailRegistryInitialized(true)
          setIsIdentityRegistryInitialized(true)
          setIsNetworkChecked(true)
        } else if (network.type === NETWORK.SANDBOX) {
          if (network.isInitialized) {
            setIsFeeJuiceInitialized(true)
            setIsEmailRegistryInitialized(true)
            setIsIdentityRegistryInitialized(true)
          }

          setIsNetworkChecked(true)
        }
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
        currentNetwork
      ) {
        let network = currentNetwork
        if (network.type === NETWORK.SANDBOX && !network.isInitialized) {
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
  
    // useEffect(() => {
    //   const initializeContracts = async () => {
    //     if (!pxe || !aztecNode) return
  
    //     try {
    //       const network = await NetworkStorage.getNetwork()
    //       if (network.type === "devnet" && network.id === DEFAULT_DEVNET_ID) {
    //         console.log("register accounts/contracts from remote obsidion pxe...")
    //         await registerContractFromObsidionPXE(pxe, aztecNode, network)
    //       }
    //     } catch (err) {
    //       console.error("Initialization failed:", err)
    //       setError(err instanceof Error ? err.message : "Failed to initialize app")
    //     }
    //   }
  
    //   if (isNetworkChecked) {
    //     initializeContracts()
    //   }
    // }, [isNetworkChecked, pxe, aztecNode])
  
    // Purpose of this is to initialise the app for local development to deploy the fee juice and and associated accounts to the sandbox/ environment.
    // Check if we're in local development
  
    useEffect(() => {
      const initializeFPC = async () => {
        if (!pxe || !aztecNode || !isNetworkChecked || !isNetworkChecked) return
  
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
              artifact: SponsoredFPCContractArtifact,
            })
  
            const feeJuicedeployer = await createFeeJuiceDeployer(
              pxe,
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
      const initializeEmail = async () => {
        if (!isFeeJuiceInitialized || !isNetworkChecked) return
  
        try {
          const storedEmailRegistryAddress = await AddressStorage.getEmailRegistryAddress()
          console.log("storedEmailRegistryAddress: ", storedEmailRegistryAddress?.toString())
          console.log("emailRegistryService: ", emailRegistryService)
  
          if (!storedEmailRegistryAddress) {
            console.log("Deploying new Email Registry contract...")
  
            if (!emailRegistryService || !pxe) return
  
            const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize()
            await LastJwkIdUpdateStorage.setLastJwkIdUpdateCheck(Date.now())
  
            const emailRegistryAddress = emailRegistry.address.toString()
            console.log("Email Registry deployment complete:", emailRegistryAddress)
            await AddressStorage.setEmailRegistryAddress(emailRegistryAddress)
  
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
    }, [isEmailRegistryInitialized, emailRegistryService, isFeeJuiceInitialized, isNetworkChecked, pxe])
  
    useEffect(() => {
      const initializeIdentityRegistry = async () => {
        if (!pxe && isFeeJuiceInitialized) return
  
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
  
            setIsIdentityRegistryInitialized(true)
          } else {
            setIsIdentityRegistryInitialized(true)
          }
          setIsIdentityRegistryInitialized(true)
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
      const initializeBurnerAccount = async () => {
        if (!pxe || !isFeeJuiceInitialized) return
  
        const paymentMethod = await getSponsoredFeePaymentMethod(pxe)
        //make this its own service
        console.log("payment method", paymentMethod)
        const admin = await getObsidionDeployer(pxe)
  
        try {
          const storedBurnerInitialization = await AddressStorage.isBurnerInitialized()
          console.log("burner registered", storedBurnerInitialization)
  
          if (storedBurnerInitialization === false) {
            console.log("deploying burner contract")
  
            const secret = Fr.random() 
            const pubKeys = (await deriveKeys(secret)).publicKeys
            const emailHash = Fr.random()
            let amount = 0; 
  
            const escrow = AccountEscrowContract.deployWithPublicKeys(
              pubKeys,
              admin as Wallet,
              amount,
              emailHash,
              admin.getAddress()
            )
  
            console.log("checking escrow registration")
            await escrow.register({skipClassRegistration: false})
            const instance = await escrow.getInstance()
            const partialAddress = await escrow.partialAddress
            if (!partialAddress) {
              throw new Error("Partial address is undefined")
            }
            await pxe.registerContract({ instance: instance, artifact: AccountEscrowContract.artifact })
            await pxe.registerAccount(secret, partialAddress)
            console.log("checking escrow send")
            await escrow.send({ fee: { paymentMethod: paymentMethod}  }).wait()
            
  
  
            console.log("registering escrow contract")
            //register the contract
            
            console.log("setting burner initialized")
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
    }, [pxe, isFeeJuiceInitialized, isBurnerContractInitialized])
  
    const handleSwitchNetwork = async () => {
      const network = await NetworkStorage.getNetwork()
      if (network.type === NETWORK.TESTNET) {
        await NetworkStorage.switchNetwork(DEFAULT_SANDBOX_PXE_NAME)
      } else {
        await NetworkStorage.switchNetwork(DEFAULT_TESTNET_PXE_NAME)
      }
      window.location.reload()
    }
    if (error) {
      return <div>Error initializing app: {error}</div>
    }
  
    if (!isFeeJuiceInitialized || !isEmailRegistryInitialized || !isIdentityRegistryInitialized || !isBurnerContractInitialized) {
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
                  {currentNetwork && currentNetwork.type === NETWORK.TESTNET
                    ? "Syncing PXE service..."
                    : currentNetwork &&
                      currentNetwork.type === NETWORK.SANDBOX &&
                      currentNetwork.isInitialized
                    ? "Syncing PXE service..."
                    : "Setting up fee payment infra and bridging Fee Juice. This may take a few minutes..."}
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
