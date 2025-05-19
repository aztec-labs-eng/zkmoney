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
import { createFeeJuiceDeployer, getSponsoredFPCAddress, PayToEmailService, ContractService, TokenTransactionService } from "@obsidion/kernel"
import { useEmail, useIdentityRegistry } from "src/hooks"
import { getObsidionDeployer, getPaymentOptions } from "src/utils"


function InitializeAppContent({ children }: { children: React.ReactNode }) {
  const { pxe, aztecNode, networkStatus, currentNetwork, setIsPXESynched } = useNetworkContext()
  const [isFeeJuiceInitialized, setIsFeeJuiceInitialized] = useState(false)
  const [isEmailRegistryInitialized, setIsEmailRegistryInitialized] = useState(false)
  const [isBurnerContractInitialized, setIsBurnerContractInitialized] = useState(false)
  const [isIdentityRegistryInitialized, setIsIdentityRegistryInitialized] = useState(false)
  const [isNetworkChecked, setIsNetworkChecked] = useState(false)
  const [contractService, setContractService] = useState<ContractService | null>(null)
  const [obsidionDeployer, setObsidionDeployer] = useState<any>(null)
  const [error, setError] = useState<string>()
  const { emailRegistryService } = useEmail(isFeeJuiceInitialized === false)
  const { identityRegistryService } = useIdentityRegistry(isFeeJuiceInitialized === false)

  // Purpose of this is to initialise the app for local development to deploy the fee juice and and associated accounts to the sandbox/ environment.
  // Check if we're in local development
  const payToEmailTokenType = "USDC";

  // Initialize ContractService
  useEffect(() => {
    const initContractService = async () => {
      if (!pxe || !aztecNode) return
      
      try {
        console.log("Starting ContractService initialization");
        
        // Get the current network
        const network = await NetworkStorage.getNetwork()
        const networkType = network.type === NETWORK.TESTNET ? 'testnet' : 'sandbox'
        console.log(`Initializing ContractService for network type: ${networkType}`);
        console.log(`Network node URL: ${network.nodeUrl}`);
        
        // Create and initialize ContractService
        const service = ContractService.getInstance(aztecNode, pxe, networkType)
        
        // For sandbox, try to load existing addresses
        if (networkType === 'sandbox') {
          try {
            console.log("Attempting to load addresses from localStorage for sandbox");
            // Try to load from localStorage first
            await service.loadContractAddresses()
            console.log("Successfully loaded contract addresses from localStorage")
          } catch (err) {
            console.warn("Failed to load contract addresses, will deploy new ones:", err)
          }
        } else {
          // For testnet, load addresses from the registry
          console.log("Attempting to load addresses from registry for testnet");
          try {
            await service.loadContractAddresses()
            console.log("Successfully loaded contract addresses from registry");
          } catch (err) {
            console.error("Error loading addresses from registry:", err);
            
            // For testnet, we'll need to get addresses directly from AddressStorage
            console.log("Will use addresses from AddressStorage when registering contracts");
          }
        }
        
        // Log what addresses we have loaded
        console.log("ContractService initialized, setting in state");
        setContractService(service)
      } catch (err) {
        console.error("Error initializing ContractService:", err)
      }
    }
    
    initContractService()
  }, [pxe, aztecNode])

  useEffect(() => {
    const initializeAppIfTestnet = async () => {
      if (!pxe || !aztecNode) return

      try {
        let network = await NetworkStorage.getNetwork()
        console.log(`Initializing app for network: ${network.name}, type: ${network.type}, node URL: ${network.nodeUrl}`)

        if (network.fetchContracts && !network.isInitialized) {
          console.log(`Registering contracts for ${network.type} using node URL: ${network.nodeUrl}`)

          // @ts-expect-error-next-line
          window.foobar = new Promise((resolve, reject) => {
            // @ts-expect-error-next-line
            window.foobarResolve = resolve
          })
          //this promise version i will need to look into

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
      if (!pxe || !aztecNode || !isNetworkChecked || !contractService) return

      try {
        // fetch address regardless of whether we're in prod or not
        // if undefined, initialize everything
        const storedFpcAddress = await AddressStorage.getFpcAddress()
        console.log("storedFpcAddress: ", storedFpcAddress)

        const network = NetworkStorage.getNetworkSync()

        if (!storedFpcAddress) {


          //^will do this using the contract service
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

          const fpcAddress = obsidionDeployerFPC.getAddress().toString()
          
          await AddressStorage.setFpcAddress(fpcAddress)
          await AddressStorage.setObsidionAccount(
            fpcAddress,
            obsidionDeployerFPCSigningKey,
          )

          console.log("Deployment complete, setting contract in context:", {
            fpcAddress: fpcAddress,
            contractAddress: feeJuiceContract.address.toString(),
            obsidionAddress: fpcAddress,
          })
          
          // Save to ContractService manually
          if (network.type === NETWORK.SANDBOX) {
            try {
              await contractService.saveContractAddresses({
                fpcAddress: fpcAddress,
                obsidionDeployerFPC: fpcAddress,
                obsidionDeployerFPCSigningKey
              }, true)
              console.log("Saved FPC address to ContractService")
            } catch (err) {
              console.error("Failed to save FPC address to ContractService:", err)
            }
          }

          // Get the obsidion deployer
          const deployer = await getObsidionDeployer(pxe, aztecNode)
          if (deployer) {
            setObsidionDeployer(deployer)
            console.log("Obsidion deployer set successfully")
          } else {
            console.error("Failed to get obsidion deployer")
          }

          setIsFeeJuiceInitialized(true)
        } else {
          // Get obsidion deployer for existing FPC address
          const deployer = await getObsidionDeployer(pxe, aztecNode)
          if (deployer) {
            setObsidionDeployer(deployer)
            console.log("Obsidion deployer set for existing FPC")
          }
          
          // Make sure the address is in the ContractService
          if (network.type === NETWORK.SANDBOX) {
            const deployerInfo = await AddressStorage.getObsidionDeployerFPC()
            if (deployerInfo) {
              try {
                await contractService.saveContractAddresses({
                  fpcAddress: storedFpcAddress.toString(),
                  obsidionDeployerFPC: storedFpcAddress.toString(),
                  obsidionDeployerFPCSigningKey: deployerInfo.key
                }, true)
                console.log("Saved existing FPC address to ContractService")
              } catch (err) {
                console.error("Failed to save existing FPC address to ContractService:", err)
              }
            }
          }
          
          setIsFeeJuiceInitialized(true)
        }
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isFeeJuiceInitialized && isNetworkChecked && contractService) {
      initializeFPC()
    }
  }, [pxe, aztecNode, isFeeJuiceInitialized, isNetworkChecked, contractService])

  useEffect(() => {
    const initializeIdentityRegistry = async () => {
      if (!isFeeJuiceInitialized || !obsidionDeployer || !contractService) {
        console.log("Waiting for obsidion deployer and contractService to be available...")
        return
      }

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
          
          // Save to ContractService manually
          const network = NetworkStorage.getNetworkSync()
          if (network.type === NETWORK.SANDBOX) {
            try {
              await contractService.saveContractAddresses({
                identityRegistry: identityRegistryAddress
              }, true)
              console.log("Saved Identity Registry address to ContractService")
            } catch (err) {
              console.error("Failed to save Identity Registry address to ContractService:", err)
            }
          }

          setIsIdentityRegistryInitialized(true)
        } else {
          // Make sure the address is in the ContractService
          const network = NetworkStorage.getNetworkSync()
          if (network.type === NETWORK.SANDBOX) {
            try {
              await contractService.saveContractAddresses({
                identityRegistry: storedIdentityRegistryAddress.toString()
              }, true)
              console.log("Saved existing Identity Registry address to ContractService")
            } catch (err) {
              console.error("Failed to save existing Identity Registry address to ContractService:", err)
            }
          }
          
          setIsIdentityRegistryInitialized(true)
        }
      } catch (err) {
        console.error("Identity Registry initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isIdentityRegistryInitialized && obsidionDeployer && contractService) {
      initializeIdentityRegistry()
    }
  }, [isIdentityRegistryInitialized, identityRegistryService, isFeeJuiceInitialized, obsidionDeployer, contractService])

  useEffect(() => {
    const initializeEmail = async () => {
      if (!isFeeJuiceInitialized || !isNetworkChecked || !obsidionDeployer || !contractService) {
        console.log("Waiting for obsidion deployer, network, and contractService to be available...")
        return
      }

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
          
          // Save to ContractService manually
          const network = NetworkStorage.getNetworkSync()
          if (network.type === NETWORK.SANDBOX) {
            try {
              await contractService.saveContractAddresses({
                emailRegistry: emailRegistryAddress
              }, true)
              console.log("Saved Email Registry address to ContractService")
            } catch (err) {
              console.error("Failed to save Email Registry address to ContractService:", err)
            }
          }

          setIsEmailRegistryInitialized(true)
        } else {
          // Make sure the address is in the ContractService
          const network = NetworkStorage.getNetworkSync()
          if (network.type === NETWORK.SANDBOX) {
            try {
              await contractService.saveContractAddresses({
                emailRegistry: storedEmailRegistryAddress.toString()
              }, true)
              console.log("Saved existing Email Registry address to ContractService")
            } catch (err) {
              console.error("Failed to save existing Email Registry address to ContractService:", err)
            }
          }
          
          setIsEmailRegistryInitialized(true)
        }
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isEmailRegistryInitialized && isNetworkChecked && obsidionDeployer && contractService) {
      initializeEmail()
    }
  }, [isEmailRegistryInitialized, emailRegistryService, isFeeJuiceInitialized, isNetworkChecked, obsidionDeployer, contractService])

  useEffect(() => {
    const initializeBurnerAccount = async () => {
      if (!pxe || !isFeeJuiceInitialized || !isNetworkChecked || !aztecNode || !obsidionDeployer || !contractService) {
        console.log("Waiting for obsidion deployer and contractService to be available...")
        return
      }

      try {
        const storedBurnerInitialization = await AddressStorage.isBurnerInitialized()

        if (storedBurnerInitialization === false) {
          console.log("deploying burner contract")

          // Use the obsidion deployer that was already set up
          const admin = obsidionDeployer
          const paymentMethod = await getPaymentOptions(pxe)
          console.log("paymentMethod: ", paymentMethod)
          const tokenService = new TokenTransactionService(pxe, aztecNode, admin, payToEmailTokenType)

          // Use PayToEmailService to deploy the escrow contract
          const payToEmailService = new PayToEmailService(admin, aztecNode, pxe, payToEmailTokenType, tokenService)
          await payToEmailService.initializeBurnerAccount(admin, pxe, paymentMethod)

          // Save to ContractService manually
          const network = NetworkStorage.getNetworkSync()
          if (network.type === NETWORK.SANDBOX) {
            try {
              await contractService.saveContractAddresses({
                burnerContract: true
              }, true)
              console.log("Saved Burner Contract status to ContractService")
            } catch (err) {
              console.error("Failed to save Burner Contract status to ContractService:", err)
            }
          }

          await AddressStorage.setBurnerInitialized()
          setIsBurnerContractInitialized(true)
        } else {
          // Make sure the burner status is in the ContractService
          const network = NetworkStorage.getNetworkSync()
          if (network.type === NETWORK.SANDBOX) {
            try {
              await contractService.saveContractAddresses({
                burnerContract: true
              }, true)
              console.log("Saved existing Burner Contract status to ContractService")
            } catch (err) {
              console.error("Failed to save existing Burner Contract status to ContractService:", err)
            }
          }
          
          setIsBurnerContractInitialized(true)
        }
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isBurnerContractInitialized && obsidionDeployer && contractService) {
      initializeBurnerAccount()
    }
  }, [pxe, aztecNode, isFeeJuiceInitialized, isBurnerContractInitialized, isNetworkChecked, obsidionDeployer, contractService])

  // Register all contracts with PXE after everything is set up
  useEffect(() => {
    const registerContracts = async () => {
      if (!contractService || !isFeeJuiceInitialized || 
          !isEmailRegistryInitialized || !isIdentityRegistryInitialized || 
          !isBurnerContractInitialized) return;
           
      try {
        console.log("Registering all contracts with PXE...");
        
        // Manually combine all addresses into one object to save to contractService
        const network = NetworkStorage.getNetworkSync();
        if (network.type === NETWORK.SANDBOX) {
          const fpcAddress = await AddressStorage.getFpcAddress();
          const emailRegistryAddress = await AddressStorage.getEmailRegistryAddress();
          const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress();
          
          if (fpcAddress && emailRegistryAddress && identityRegistryAddress) {
            const deployerInfo = await AddressStorage.getObsidionDeployerFPC();
            const obsidionDeployerFPCSigningKey = deployerInfo ? deployerInfo.key : undefined;
            
            if (obsidionDeployerFPCSigningKey) {
              // Final save of all addresses in one go to ensure consistency
              await contractService.saveContractAddresses({
                fpcAddress: fpcAddress.toString(),
                obsidionDeployerFPC: fpcAddress.toString(),
                obsidionDeployerFPCSigningKey,
                emailRegistry: emailRegistryAddress.toString(),
                identityRegistry: identityRegistryAddress.toString(),
                burnerContract: true
              }, true);
              
              console.log("Saved all contract addresses to ContractService before registration");
            }
          }
        }
        
        // Now register all contracts with PXE
        await contractService.registerAllContracts();
        console.log("Contract registration complete");
      } catch (err) {
        console.error("Error registering contracts:", err);
      }
    };
    
    registerContracts();
  }, [
    contractService, 
    isFeeJuiceInitialized,
    isEmailRegistryInitialized, 
    isIdentityRegistryInitialized,
    isBurnerContractInitialized
  ]);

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
