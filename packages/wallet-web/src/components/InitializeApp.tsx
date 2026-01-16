import { useEffect, useState } from "react"
import {
  createFpcDeployer,
  getExistingObsidionDeployerFPC,
  PayToEmailService,
  TokenService,
  DEFAULT_CONTRACTS,
  MYSC_CONTRACTS_DATA,
} from "@obsidion/sdk"
import {
  NetworkStorage,
  LastJwkIdUpdateStorage,
  NETWORK,
  DEFAULT_SANDBOX_NAME,
  DEFAULT_TESTNET_NAME,
  useAztecContext,
  useContractServiceContext,
  useEmailContext,
  useIdentityContext,
  useNetworks,
  faucetAssets,
} from "@obsidion/front-core"
import { useAuthenticator } from "src/hooks"

function InitializeAppContent({ children }: { children: React.ReactNode }) {
  // hooks
  const { obsidionWallet, networkStatus, currentNetwork } = useAztecContext()
  const { contractService, obsidionDeployer, setObsidionDeployer } = useContractServiceContext()
  const { emailRegistryService } = useEmailContext()
  const { identityRegistryService } = useIdentityContext()
  const { webAuthnAuthenticatorService, devModeAuthenticatorService } = useAuthenticator()
  const { handleResetNetwork } = useNetworks()

  // state
  const [isObsidionDeployerInitialized, setIsObsidionDeployerInitialized] = useState(false)
  const [isEmailRegistryInitialized, setIsEmailRegistryInitialized] = useState(false)
  const [isBurnerContractInitialized, setIsBurnerContractInitialized] = useState(false)
  const [isIdentityRegistryInitialized, setIsIdentityRegistryInitialized] = useState(false)
  const [isAuthenticatorModulesInitialized, setIsAuthenticatorModulesInitialized] = useState(false)
  const [isFaucetInitialized, setIsFaucetInitialized] = useState(false)
  const [error, setError] = useState<string>()
  const [initPhase, setInitPhase] = useState<number>(1)
  const [showProgressBar, setShowProgressBar] = useState(false)

  // Show progress bar after 1 second delay
  useEffect(() => {
    const timer = setTimeout(() => {
      setShowProgressBar(true)
    }, 2500)

    return () => clearTimeout(timer)
  }, [])

  // Purpose of this is to initialise the app for local development to deploy the fee juice and and associated accounts to the sandbox/ environment.
  // Check if we're in local development
  useEffect(() => {
    const initializeAppIfTestnet = async () => {
      if (!obsidionWallet || !contractService) return

      try {
        if (contractService.getActiveNetwork() === NETWORK.TESTNET) {
          setIsObsidionDeployerInitialized(true)
          setIsEmailRegistryInitialized(true)
          setIsIdentityRegistryInitialized(true)
          setIsBurnerContractInitialized(true)
          setIsFaucetInitialized(true)
        }
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }
    initializeAppIfTestnet()
  }, [obsidionWallet, contractService])

  useEffect(() => {
    const loadPhase = async () => {
      if (isObsidionDeployerInitialized && initPhase === 1) {
        setInitPhase(2)
      }

      if (isIdentityRegistryInitialized && isEmailRegistryInitialized && initPhase === 2) {
        setInitPhase(3)
      }

      if (isBurnerContractInitialized && isFaucetInitialized && initPhase === 3) {
        setInitPhase(4)
      }

      if (isAuthenticatorModulesInitialized && initPhase === 4) {
        setInitPhase(5)

        if (currentNetwork) {
          currentNetwork.isInitialized = true
          await NetworkStorage.get().updateNetwork(currentNetwork.name, currentNetwork)
        }
      }
    }
    loadPhase()
  }, [
    currentNetwork,
    initPhase,
    isObsidionDeployerInitialized,
    isIdentityRegistryInitialized,
    isEmailRegistryInitialized,
    isBurnerContractInitialized,
    isFaucetInitialized,
    isAuthenticatorModulesInitialized,
  ])

  // // Purpose of this is to initialise the app for local development to deploy the fee juice and and associated accounts to the sandbox/ environment.
  // // Check if we're in local development

  // useEffect(() => {
  //   const initializeObsidionDeployerFPC = async () => {
  //     if (!obsidionWallet || !contractService || !currentNetwork) return

  //     // ugly but...
  //     if (currentNetwork.type === NETWORK.TESTNET) return

  //     try {
  //       // fetch address regardless of whether we're in prod or not
  //       // if undefined, initialize everything
  //       const storedFpcAddress = await contractService.getContractAddress(
  //         DEFAULT_CONTRACTS.obsidionDeployerFPC,
  //       )

  //       if (!storedFpcAddress) {
  //         console.log("Deploying new FeeJuice contract...")
  //         const feeJuicedeployer = await createFpcDeployer(
  //           obsidionWallet,
  //           currentNetwork.l1RpcUrl,
  //           currentNetwork.type === NETWORK.TESTNET,
  //           {},
  //         )

  //         if (!feeJuicedeployer) {
  //           console.error("Failed to create fee juice deployer")
  //           return
  //         }

  //         const { feeJuiceContract, obsidionDeployerFPC, obsidionDeployerFPCSigningKey } =
  //           await feeJuicedeployer.setup()

  //         await contractService.setContractAddress(
  //           DEFAULT_CONTRACTS.obsidionDeployerFPC,
  //           obsidionDeployerFPC.getAddress(),
  //         )
  //         await contractService.setMyscContractData(
  //           MYSC_CONTRACTS_DATA.obsidionDeployerFPCSigningKey,
  //           obsidionDeployerFPCSigningKey,
  //         )

  //         setObsidionDeployer(obsidionDeployerFPC)
  //         console.log("Deployment complete, setting contract in context:", {
  //           fpcAddress: obsidionDeployerFPC.getAddress().toString(),
  //           contractAddress: feeJuiceContract.address.toString(),
  //           obsidionAddress: obsidionDeployerFPC.getAddress().toString(),
  //         })

  //         setIsObsidionDeployerInitialized(true)
  //       } else {
  //         // FPC already exists, recreate the account from storage
  //         console.log("FPC already deployed, recreating account from storage...")
  //         const signingKey = contractService.getMyscContractData(
  //           MYSC_CONTRACTS_DATA.obsidionDeployerFPCSigningKey,
  //         )
  //         if (!signingKey || typeof signingKey !== "string") {
  //           throw new Error("FPC signing key not found in storage")
  //         }
  //         const account = await getExistingObsidionDeployerFPC(
  //           obsidionWallet,
  //           storedFpcAddress,
  //           signingKey,
  //         )
  //         console.log("Account recreated:", account.getAddress().toString())
  //         setObsidionDeployer(account)
  //         setIsObsidionDeployerInitialized(true)
  //       }
  //     } catch (err) {
  //       console.error("Initialization failed:", err)
  //       setError(err instanceof Error ? err.message : "Failed to initialize app")
  //     }
  //   }

  //   if (!isObsidionDeployerInitialized) {
  //     initializeObsidionDeployerFPC()
  //   }
  // }, [isObsidionDeployerInitialized, obsidionWallet, currentNetwork, contractService])

  // useEffect(() => {
  //   // const initializeIdentityRegistry = async () => {
  //   //   console.log(
  //   //     "initializeIdentityRegistry",
  //   //     contractService,
  //   //     identityRegistryService,
  //   //     obsidionWallet,
  //   //     obsidionDeployer,
  //   //   )
  //   //   if (!contractService || !identityRegistryService) return

  //   //   try {
  //   //     const storedIdentityRegistryAddress = await contractService.getContractAddress(
  //   //       DEFAULT_CONTRACTS.identityRegistry,
  //   //     )

  //   //     if (!storedIdentityRegistryAddress) {
  //   //       // Only deploy if we're at the right phase AND contract doesn't exist
  //   //       if (initPhase < 2) return

  //   //       console.log("Deploying new Identity Registry contract...")

  //   //       const identityRegistry = await identityRegistryService.deployIdentityRegistry()

  //   //       // Save the newly deployed address to storage
  //   //       const identityRegistryAddress = identityRegistry.address.toString()
  //   //       console.log("Identity Registry deployment complete. Address:", identityRegistryAddress)
  //   //       contractService.setContractAddress(
  //   //         DEFAULT_CONTRACTS.identityRegistry,
  //   //         identityRegistry.address,
  //   //       )
  //   //       console.log("Identity Registry address saved to storage successfully")

  //   //       setIsIdentityRegistryInitialized(true)
  //   //     } else {
  //   //       // Contract already exists, mark as initialized
  //   //       setIsIdentityRegistryInitialized(true)
  //   //     }
  //   //   } catch (err) {
  //   //     console.error("Identity Registry initialization failed:", err)
  //   //     setError(err instanceof Error ? err.message : "Failed to initialize app")
  //   //   }
  //   // }

  //   // if (!isIdentityRegistryInitialized) {
  //   //   initializeIdentityRegistry()
  //   // }
  //   setIsIdentityRegistryInitialized(true)
  // }, [initPhase, isIdentityRegistryInitialized, identityRegistryService, contractService])

  // useEffect(() => {
  //   const initializeEmail = async () => {
  //     console.log("initializeEmail", contractService, emailRegistryService, obsidionWallet)
  //     if (!contractService || !emailRegistryService || !obsidionWallet) return

  //     try {
  //       const storedEmailRegistryAddress = await contractService.getContractAddress(
  //         DEFAULT_CONTRACTS.emailRegistry,
  //       )

  //       if (!storedEmailRegistryAddress) {
  //         // Only deploy if we're at the right phase AND contract doesn't exist
  //         if (initPhase < 2) return

  //         console.log("Deploying new Email Registry contract...")

  //         const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize()
  //         await LastJwkIdUpdateStorage.get().setLastJwkIdUpdateCheck(Date.now())

  //         const emailRegistryAddress = emailRegistry.address.toString()
  //         console.log("Email Registry deployment complete:", emailRegistryAddress)
  //         contractService.setContractAddress("emailRegistry", emailRegistry.address)

  //         setIsEmailRegistryInitialized(true)
  //       } else {
  //         // Contract already exists, mark as initialized
  //         setIsEmailRegistryInitialized(true)
  //       }
  //     } catch (err) {
  //       console.error("Initialization failed:", err)
  //       setError(err instanceof Error ? err.message : "Failed to initialize app")
  //     }
  //   }

  //   if (!isEmailRegistryInitialized) {
  //     initializeEmail()
  //   }
  // }, [initPhase, isEmailRegistryInitialized, emailRegistryService, contractService])

  // useEffect(() => {
  //   const initializeBurnerAccount = async () => {
  //     if (!obsidionWallet || !contractService || !obsidionDeployer) return

  //     try {
  //       const myscContractData = await contractService.getMyscContractData(
  //         MYSC_CONTRACTS_DATA.burnerContract,
  //       )

  //       if (myscContractData === false) {
  //         // Only deploy if we're at the right phase AND contract doesn't exist
  //         if (initPhase < 3) return
  //         // Use PayToEmailService to create a dummy/burner email payment
  //         // This is just to have the contract class initialized

  //         //need new tokenServiec for this
  //         const tokenService = await TokenService.create(obsidionWallet, obsidionDeployer)

  //         // Use PayToEmailService to deploy the escrow contract
  //         const payToEmailService = new PayToEmailService(
  //           obsidionWallet,
  //           obsidionDeployer,
  //           obsidionWallet.node,
  //           tokenService,
  //         )

  //         // const paymentMethod = await getPaymentOptions(obsidionDeployer.getAddress(), true)
  //         const paymentMethod = await obsidionWallet.getDefaultPaymentOptions(
  //           obsidionDeployer.getAddress(),
  //           true,
  //         )
  //         await payToEmailService.initializeBurnerAccount(obsidionDeployer, paymentMethod)

  //         await contractService.setMyscContractData(MYSC_CONTRACTS_DATA.burnerContract, true)
  //         setIsBurnerContractInitialized(true)
  //       } else {
  //         // Contract already exists, mark as initialized
  //         setIsBurnerContractInitialized(true)
  //       }
  //     } catch (err) {
  //       console.error("Initialization failed:", err)
  //       setError(err instanceof Error ? err.message : "Failed to initialize app")
  //     }
  //   }

  //   if (!isBurnerContractInitialized) {
  //     initializeBurnerAccount()
  //   }
  // }, [initPhase, isBurnerContractInitialized, obsidionWallet, contractService, obsidionDeployer])

  // useEffect(() => {
  //   const initializeFaucet = async () => {
  //     if (!obsidionWallet || !contractService || !obsidionDeployer) return

  //     try {
  //       const storedDripperAddress = await contractService.getContractAddress(
  //         DEFAULT_CONTRACTS.tokenDripper,
  //       )
  //       const storedDAIAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.DAI)
  //       const storedUSDCAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC)
  //       const storedETHAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.WETH)

  //       if (!storedDripperAddress || !storedUSDCAddress || !storedDAIAddress || !storedETHAddress) {
  //         const tokenService = await TokenService.create(obsidionWallet, obsidionDeployer)

  //         if (!storedDripperAddress) {
  //           // Only deploy if we're at the right phase AND contract doesn't exist
  //           if (initPhase < 3) return

  //           console.log("Deploying new Dripper contract...")

  //           await tokenService.deployDripper(obsidionDeployer)
  //         }

  //         if (!storedUSDCAddress) {
  //           // Only deploy if we're at the right phase AND contracts don't exist
  //           if (initPhase < 3) return

  //           console.log("Deploying new USDC contract...")

  //           const token = faucetAssets[2]
  //           await tokenService.deployToken(
  //             token.name,
  //             token.symbol,
  //             token.decimals,
  //             undefined,
  //             obsidionDeployer,
  //           )

  //           // Log the contract class ID
  //           const usdcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC)
  //           if (usdcAddress) {
  //             const usdcInstance = await obsidionWallet.pxe.getContractInstance(usdcAddress)
  //             console.log(
  //               "USDC Contract Class ID:",
  //               usdcInstance?.originalContractClassId.toString(),
  //             )
  //           }
  //         }

  //         if (!storedDAIAddress) {
  //           // Only deploy if we're at the right phase AND contracts don't exist
  //           if (initPhase < 3) return

  //           console.log("Deploying new DAI contract...")

  //           const token = faucetAssets[1]
  //           await tokenService.deployToken(
  //             token.name,
  //             token.symbol,
  //             token.decimals,
  //             undefined,
  //             obsidionDeployer,
  //           )

  //           // Log the contract class ID
  //           const daiAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.DAI)
  //           if (daiAddress) {
  //             const daiInstance = await obsidionWallet.pxe.getContractInstance(daiAddress)
  //             console.log("DAI Contract Class ID:", daiInstance?.originalContractClassId.toString())
  //           }
  //         }

  //         if (!storedETHAddress) {
  //           // Only deploy if we're at the right phase AND contracts don't exist
  //           if (initPhase < 3) return

  //           console.log("Deploying new WETH contract...")

  //           const token = faucetAssets[0]
  //           await tokenService.deployToken(
  //             token.name,
  //             token.symbol,
  //             token.decimals,
  //             undefined,
  //             obsidionDeployer,
  //           )

  //           // Log the contract class ID
  //           const wethAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.WETH)
  //           if (wethAddress) {
  //             const wethInstance = await obsidionWallet.pxe.getContractInstance(wethAddress)
  //             console.log(
  //               "WETH Contract Class ID:",
  //               wethInstance?.originalContractClassId.toString(),
  //             )
  //           }
  //         }

  //         setIsFaucetInitialized(true)
  //       } else {
  //         setIsFaucetInitialized(true)
  //       }
  //     } catch (err) {
  //       console.error("Dripper initialization failed:", err)
  //       setError(err instanceof Error ? err.message : "Failed to initialize app")
  //     }
  //   }

  //   if (!isFaucetInitialized) {
  //     initializeFaucet()
  //   }
  // }, [obsidionWallet, initPhase, contractService, obsidionDeployer])

  // useEffect(() => {
  //   const initializeAuthenticatorModules = async () => {
  //     if (
  //       !obsidionWallet ||
  //       !contractService ||
  //       !obsidionDeployer ||
  //       !webAuthnAuthenticatorService ||
  //       !devModeAuthenticatorService
  //     )
  //       return

  //     try {
  //       const storedWebauthnModuleAddress = await contractService.getContractAddress(
  //         DEFAULT_CONTRACTS.webauthnModule,
  //       )
  //       const storedDevModuleAddress = await contractService.getContractAddress(
  //         DEFAULT_CONTRACTS.devModule,
  //       )

  //       if (!storedWebauthnModuleAddress || !storedDevModuleAddress) {
  //         // Only deploy if we're at the right phase AND contracts don't exist
  //         if (initPhase < 4 || !isFaucetInitialized) return

  //         console.log("Deploying new Authenticator Module contracts...")

  //         if (!storedWebauthnModuleAddress) {
  //           try {
  //             const webauthnModuleAddress = await webAuthnAuthenticatorService.getModuleAddress()
  //             if (!webauthnModuleAddress) {
  //               console.error("Webauthn module address not found")
  //               return
  //             }
  //           } catch (err) {
  //             console.error("Webauthn module initialization failed:", err)
  //             return
  //           }
  //         }

  //         if (!storedDevModuleAddress) {
  //           try {
  //             const devModuleAddress = await devModeAuthenticatorService.getModuleAddress()
  //             if (!devModuleAddress) {
  //               console.error("Dev module address not found")
  //               return
  //             }
  //           } catch (err) {
  //             console.error("Dev module initialization failed:", err)
  //             return
  //           }
  //         }

  //         setIsAuthenticatorModulesInitialized(true)
  //       } else {
  //         // Contracts already exist, mark as initialized
  //         setIsAuthenticatorModulesInitialized(true)
  //       }
  //     } catch (err) {
  //       console.error("Dripper initialization failed:", err)
  //       setError(err instanceof Error ? err.message : "Failed to initialize app")
  //     }
  //   }

  //   if (!isAuthenticatorModulesInitialized) {
  //     initializeAuthenticatorModules()
  //   }
  // }, [
  //   obsidionWallet,
  //   initPhase,
  //   isFaucetInitialized,
  //   contractService,
  //   obsidionDeployer,
  //   webAuthnAuthenticatorService,
  //   devModeAuthenticatorService,
  // ])

  // const handleSwitchNetwork = async () => {
  //   const network = await NetworkStorage.get().getNetwork()
  //   if (network.type === NETWORK.TESTNET) {
  //     await NetworkStorage.get().switchNetwork(DEFAULT_SANDBOX_NAME)
  //   } else {
  //     await NetworkStorage.get().switchNetwork(DEFAULT_TESTNET_NAME)
  //   }
  //   window.location.reload()
  // }

  // const resetNetwork = async () => {
  //   const message = `Are you sure you want to reset all data for Sandbox? This will clear all accounts, balances, tokens, and contacts for this network.`

  //   if (window.confirm(message)) {
  //     const success = await handleResetNetwork()
  //     if (success) {
  //       window.location.reload()
  //     }
  //   } else {
  //     console.log("handleResetNetwork: User cancelled")
  //   }
  // }

  // useEffect(() => {
  //   if (
  //     error === "Failed to execute 'get' on 'IDBObjectStore': The transaction is not active." ||
  //     error === "Failed to execute 'put' on 'IDBObjectStore': The transaction is not active." ||
  //     error === "Failed to execute 'put' on 'IDBObjectStore': The transaction has finished."
  //   ) {
  //     window.location.reload()
  //   }
  // }, [error])

  // if (error) {
  //   return (
  //     <div className="flex items-center justify-center min-h-screen bg-white dark:bg-black">
  //       <div className="flex flex-col items-center justify-center space-y-4 text-center">
  //         <div className="text-red-600 dark:text-red-400 text-lg font-medium">
  //           Error initializing app: {error}
  //         </div>
  //         <div className="text-gray-600 dark:text-gray-400 text-sm">
  //           Reload the page to re-try initializing the app
  //         </div>
  //       </div>
  //     </div>
  //   )
  // }

  // if (currentNetwork && currentNetwork?.type == NETWORK.SANDBOX && initPhase !== 5) {
  //   return (
  //     <div className="flex items-center justify-center min-h-screen bg-white dark:bg-black">
  //       <div className="flex flex-col items-center justify-center space-y-8">
  //         {networkStatus === "unstable" ? (
  //           <>
  //             <h3 className="text-2xl font-bold text-black dark:text-white">
  //               PXE might be down. Please check the status of{" "}
  //               {currentNetwork && currentNetwork.type}.
  //             </h3>

  //             <div className="flex items-center justify-center space-x-4">
  //               {currentNetwork && currentNetwork.type === NETWORK.SANDBOX && (
  //                 <button
  //                   className="text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap px-4 py-2 text-sm font-medium"
  //                   onClick={resetNetwork}
  //                 >
  //                   Reset Sandbox Storage
  //                 </button>
  //               )}

  //               <button
  //                 className="text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap px-4 py-2 text-sm font-medium"
  //                 onClick={async () => {
  //                   await handleSwitchNetwork()
  //                   window.location.reload()
  //                 }}
  //               >
  //                 Switch Network to{" "}
  //                 {currentNetwork && currentNetwork.type === NETWORK.TESTNET
  //                   ? NETWORK.SANDBOX
  //                   : NETWORK.TESTNET}
  //               </button>
  //             </div>
  //           </>
  //         ) : (
  //           <>
  //             {showProgressBar ? (
  //               <>
  //                 <div className="flex flex-col items-center justify-center space-y-2">
  //                   <div className="flex items-center justify-center space-x-4">
  //                     <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-purple-600 dark:border-purple-500" />
  //                     <h2 className="text-2xl font-bold text-black dark:text-white">
  //                       Initializing Obsidion on Sandbox...
  //                     </h2>
  //                   </div>
  //                   <p className="text-xs text-black dark:text-gray-400 text-center">
  //                     *This may take more than a minute
  //                   </p>
  //                 </div>

  //                 {/* Progress Bar */}
  //                 <div className="flex flex-col items-center space-y-2 w-80">
  //                   <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2.5">
  //                     <div
  //                       className="bg-purple-600 dark:bg-purple-500 h-2.5 rounded-full transition-all duration-300 ease-out"
  //                       style={{ width: `${(initPhase / 5) * 100}%` }}
  //                     ></div>
  //                   </div>
  //                   <p className="text-sm text-gray-600 dark:text-gray-400">{initPhase} / 5</p>
  //                 </div>
  //                 <div className="mt-4 flex flex-col items-center justify-center space-y-6">
  //                   <h2 className="text-black dark:text-white">
  //                     {initPhase === 1
  //                       ? "1. Setting up fee payment infra and bridging Fee Juice..."
  //                       : initPhase === 2
  //                       ? "2. Setting up email and identity registry..."
  //                       : initPhase === 3
  //                       ? "3. Setting up faucet and pay-to-email features..."
  //                       : initPhase === 4
  //                       ? "4. Setting up authenticator modules..."
  //                       : "5. Done!"}
  //                   </h2>
  //                 </div>
  //               </>
  //             ) : (
  //               <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-purple-600 dark:border-purple-500" />
  //             )}
  //           </>
  //         )}
  //       </div>
  //     </div>
  //   )
  // }

  return children
}

export function InitializeApp({ children }: { children: React.ReactNode }) {
  return <InitializeAppContent>{children}</InitializeAppContent>
}
