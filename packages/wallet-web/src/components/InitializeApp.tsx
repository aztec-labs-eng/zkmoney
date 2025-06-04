import { useEffect, useState } from "react"
import {
  NetworkStorage,
  LastJwkIdUpdateStorage,
  NETWORK,
  DEFAULT_SANDBOX_NAME,
  DEFAULT_TESTNET_NAME,
  faucetAssets,
} from "src/backend"
import { useNetworkContext, useContractServiceContext } from "src/contexts"
import {
  createFeeJuiceDeployer,
  PayToEmailService,
  TokenService,
  getPaymentOptions,
} from "@obsidion/kernel"
import { useAuthenticator, useEmail, useIdentityRegistry } from "src/hooks"

function InitializeAppContent({ children }: { children: React.ReactNode }) {
  // hooks
  const { pxe, aztecNode, networkStatus, currentNetwork } = useNetworkContext()
  const { contractService, obsidionDeployer, setObsidionDeployer } = useContractServiceContext()
  const { emailRegistryService } = useEmail()
  const { identityRegistryService } = useIdentityRegistry()
  const { webAuthnAuthenticatorService, devModeAuthenticatorService } = useAuthenticator()

  // state
  const [isObsidionDeployerInitialized, setIsObsidionDeployerInitialized] = useState(false)
  const [isEmailRegistryInitialized, setIsEmailRegistryInitialized] = useState(false)
  const [isBurnerContractInitialized, setIsBurnerContractInitialized] = useState(false)
  const [isIdentityRegistryInitialized, setIsIdentityRegistryInitialized] = useState(false)
  const [isAuthenticatorModulesInitialized, setIsAuthenticatorModulesInitialized] = useState(false)
  const [isFaucetInitialized, setIsFaucetInitialized] = useState(false)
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
      if (!pxe || !aztecNode || !contractService) return
      if (!pxe || !aztecNode || !contractService) return

      try {
        if (contractService.getActiveNetwork() === NETWORK.TESTNET) {
          setIsObsidionDeployerInitialized(true)
        if (contractService.getActiveNetwork() === NETWORK.TESTNET) {
          setIsObsidionDeployerInitialized(true)
          setIsEmailRegistryInitialized(true)
          setIsIdentityRegistryInitialized(true)
          setIsBurnerContractInitialized(true)
          setIsFaucetInitialized(true)
          setIsBurnerContractInitialized(true)
          setIsFaucetInitialized(true)
        }
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }
    initializeAppIfTestnet()
  }, [pxe, aztecNode, contractService])
  }, [pxe, aztecNode, contractService])

  useEffect(() => {
    // if (isObsidionDeployerInitialized && initPhase < 2) {
    //   setInitPhase(2)
    // }

    // if (isIdentityRegistryInitialized && isEmailRegistryInitialized && initPhase < 3) {
    //   setInitPhase(3)
    // }

    // if (isBurnerContractInitialized && isFaucetInitialized && initPhase < 4) {
    //   setInitPhase(4)
    // }

    // if (isAuthenticatorModulesInitialized && initPhase < 5) {
    //   setInitPhase(5)

    //   if (currentNetwork) {
    //     currentNetwork.isInitialized = true
    //     NetworkStorage.updateNetwork(currentNetwork.name, currentNetwork)
    //   }
    // }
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
        NetworkStorage.updateNetwork(currentNetwork.name, currentNetwork)
      }
    }
  }, [
    currentNetwork,
    initPhase,
    isObsidionDeployerInitialized,
    isIdentityRegistryInitialized,
    isEmailRegistryInitialized,
    isBurnerContractInitialized,
    isFaucetInitialized,
    isAuthenticatorModulesInitialized,
    isEmailRegistryInitialized,
    isBurnerContractInitialized,
    isFaucetInitialized,
    isAuthenticatorModulesInitialized,
  ])

  // Purpose of this is to initialise the app for local development to deploy the fee juice and and associated accounts to the sandbox/ environment.
  // Check if we're in local development

  useEffect(() => {
    const initializeObsidionDeployerFPC = async () => {
      if (!pxe || !aztecNode || !contractService || !currentNetwork) return
    const initializeObsidionDeployerFPC = async () => {
      if (!pxe || !aztecNode || !contractService || !currentNetwork) return

      try {
        // fetch address regardless of whether we're in prod or not
        // if undefined, initialize everything
        const storedFpcAddress = await contractService.getContractAddress("obsidionDeployerFPC")

        if (!storedFpcAddress) {
          console.log("Deploying new FeeJuice contract...")
          const feeJuicedeployer = await createFeeJuiceDeployer(
            pxe,
            aztecNode,
            currentNetwork.l1RpcUrl,
            currentNetwork.type === NETWORK.TESTNET,
            currentNetwork.l1RpcUrl,
            currentNetwork.type === NETWORK.TESTNET,
            {},
          )

          if (!feeJuicedeployer) {
            console.error("Failed to create fee juice deployer")
            return
          }


          if (!feeJuicedeployer) {
            console.error("Failed to create fee juice deployer")
            return
          }

          const { feeJuiceContract, obsidionDeployerFPC, obsidionDeployerFPCSigningKey } =
            await feeJuicedeployer.setup()

          contractService.setContractAddress(
            "obsidionDeployerFPC",
            obsidionDeployerFPC.getAddress(),
          )
          contractService.setMyscContractData(
            "obsidionDeployerFPCSigningKey",
          contractService.setContractAddress(
            "obsidionDeployerFPC",
            obsidionDeployerFPC.getAddress(),
          )
          contractService.setMyscContractData(
            "obsidionDeployerFPCSigningKey",
            obsidionDeployerFPCSigningKey,
          )

          setObsidionDeployer(obsidionDeployerFPC)
          setObsidionDeployer(obsidionDeployerFPC)
          console.log("Deployment complete, setting contract in context:", {
            fpcAddress: obsidionDeployerFPC.getAddress().toString(),
            contractAddress: feeJuiceContract.address.toString(),
            obsidionAddress: obsidionDeployerFPC.getAddress().toString(),
          })

          setIsObsidionDeployerInitialized(true)
          setIsObsidionDeployerInitialized(true)
        } else {
          setIsObsidionDeployerInitialized(true)
          setIsObsidionDeployerInitialized(true)
        }
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isObsidionDeployerInitialized) {
      initializeObsidionDeployerFPC()
    if (!isObsidionDeployerInitialized) {
      initializeObsidionDeployerFPC()
    }
  }, [isObsidionDeployerInitialized, pxe, aztecNode, currentNetwork, contractService])
  }, [isObsidionDeployerInitialized, pxe, aztecNode, currentNetwork, contractService])

  useEffect(() => {
    const initializeIdentityRegistry = async () => {
      if (!contractService || !identityRegistryService) return
      if (!contractService || !identityRegistryService) return

      try {
        const storedIdentityRegistryAddress = await contractService.getContractAddress(
          "identityRegistry",
        )

        if (!storedIdentityRegistryAddress) {
          // Only deploy if we're at the right phase AND contract doesn't exist
          if (initPhase < 2) return

          // Only deploy if we're at the right phase AND contract doesn't exist
          if (initPhase < 2) return

          console.log("Deploying new Identity Registry contract...")

          const identityRegistry = await identityRegistryService.deployIdentityRegistry()

          // Save the newly deployed address to storage
          const identityRegistryAddress = identityRegistry.address.toString()
          console.log("Identity Registry deployment complete. Address:", identityRegistryAddress)
          contractService.setContractAddress("identityRegistry", identityRegistry.address)
          contractService.setContractAddress("identityRegistry", identityRegistry.address)
          console.log("Identity Registry address saved to storage successfully")

          setIsIdentityRegistryInitialized(true)
        } else {
          // Contract already exists, mark as initialized
          // Contract already exists, mark as initialized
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
  }, [initPhase, isIdentityRegistryInitialized, identityRegistryService, contractService])
  }, [initPhase, isIdentityRegistryInitialized, identityRegistryService, contractService])

  useEffect(() => {
    const initializeEmail = async () => {
      if (!contractService || !emailRegistryService) return
      if (!contractService || !emailRegistryService) return

      try {
        const storedEmailRegistryAddress = await contractService.getContractAddress("emailRegistry")

        if (!storedEmailRegistryAddress) {
          // Only deploy if we're at the right phase AND contract doesn't exist
          if (initPhase < 2) return

          // Only deploy if we're at the right phase AND contract doesn't exist
          if (initPhase < 2) return

          console.log("Deploying new Email Registry contract...")

          const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize()
          await LastJwkIdUpdateStorage.setLastJwkIdUpdateCheck(Date.now())

          const emailRegistryAddress = emailRegistry.address.toString()
          console.log("Email Registry deployment complete:", emailRegistryAddress)
          contractService.setContractAddress("emailRegistry", emailRegistry.address)
          contractService.setContractAddress("emailRegistry", emailRegistry.address)

          setIsEmailRegistryInitialized(true)
        } else {
          // Contract already exists, mark as initialized
          // Contract already exists, mark as initialized
          setIsEmailRegistryInitialized(true)
        }
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isEmailRegistryInitialized) {
    if (!isEmailRegistryInitialized) {
      initializeEmail()
    }
  }, [initPhase, isEmailRegistryInitialized, emailRegistryService, contractService])
  }, [initPhase, isEmailRegistryInitialized, emailRegistryService, contractService])

  useEffect(() => {
    const initializeBurnerAccount = async () => {
      if (!pxe || !aztecNode || !contractService || !obsidionDeployer) return
      if (!pxe || !aztecNode || !contractService || !obsidionDeployer) return

      try {
        const myscContractData = contractService.getMyscContractData("burnerContract")
        const myscContractData = contractService.getMyscContractData("burnerContract")

        if (myscContractData === false) {
          // Only deploy if we're at the right phase AND contract doesn't exist
          if (initPhase < 3) return
        if (myscContractData === false) {
          // Only deploy if we're at the right phase AND contract doesn't exist
          if (initPhase < 3) return
          // Use PayToEmailService to create a dummy/burner email payment
          // This is just to have the contract class initialized

          //need new tokenServiec for this
          const tokenService = new TokenService(pxe, aztecNode, obsidionDeployer)

          //need new tokenServiec for this
          const tokenService = new TokenService(pxe, aztecNode, obsidionDeployer)

          // Use PayToEmailService to deploy the escrow contract
          const payToEmailService = new PayToEmailService(
            obsidionDeployer,
            aztecNode,
            pxe,
            tokenService,
          )

          const paymentMethod = await getPaymentOptions(true)
          await payToEmailService.initializeBurnerAccount(obsidionDeployer, pxe, paymentMethod)
          const payToEmailService = new PayToEmailService(
            obsidionDeployer,
            aztecNode,
            pxe,
            tokenService,
          )

          const paymentMethod = await getPaymentOptions(true)
          await payToEmailService.initializeBurnerAccount(obsidionDeployer, pxe, paymentMethod)

          contractService.setMyscContractData("burnerContract", true)
          contractService.setMyscContractData("burnerContract", true)
          setIsBurnerContractInitialized(true)
        } else {
          // Contract already exists, mark as initialized
          // Contract already exists, mark as initialized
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
  }, [initPhase, isBurnerContractInitialized, pxe, aztecNode, contractService, obsidionDeployer])
  }, [initPhase, isBurnerContractInitialized, pxe, aztecNode, contractService, obsidionDeployer])

  useEffect(() => {
    const initializeFaucet = async () => {
      if (!pxe || !aztecNode || !contractService || !obsidionDeployer) return
    const initializeFaucet = async () => {
      if (!pxe || !aztecNode || !contractService || !obsidionDeployer) return

      try {
        const storedDripperAddress = await contractService.getContractAddress("tokenDripper")
        const storedDAIAddress = await contractService.getContractAddress("DAI")
        const storedUSDCAddress = await contractService.getContractAddress("USDC")
        const storedETHAddress = await contractService.getContractAddress("ETH")
      try {
        const storedDripperAddress = await contractService.getContractAddress("tokenDripper")
        const storedDAIAddress = await contractService.getContractAddress("DAI")
        const storedUSDCAddress = await contractService.getContractAddress("USDC")
        const storedETHAddress = await contractService.getContractAddress("ETH")

        if (!storedDripperAddress || !storedUSDCAddress || !storedDAIAddress || !storedETHAddress) {
          if (!storedDripperAddress) {
            // Only deploy if we're at the right phase AND contract doesn't exist
            if (initPhase < 3) return

            console.log("Deploying new Dripper contract...")
            const options = await getPaymentOptions(true)
            const { DripperContract } = await import(
              "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Dripper"
            )
            const dripper = await DripperContract.deploy(obsidionDeployer).send(options).deployed()

            contractService.setContractAddress("tokenDripper", dripper.address)
          }

          const tokenService = new TokenService(pxe, aztecNode, obsidionDeployer)

          if (!storedUSDCAddress) {
            // Only deploy if we're at the right phase AND contracts don't exist
            if (initPhase < 3) return

            console.log("Deploying new USDC contract...")

            const token = faucetAssets[2]
            const USDCAddress = await tokenService.deployToken(
              obsidionDeployer,
              token.name,
              token.symbol,
              token.decimals,
            )
            contractService.setContractAddress("USDC", USDCAddress)
          }

          if (!storedDAIAddress) {
            // Only deploy if we're at the right phase AND contracts don't exist
            if (initPhase < 3) return

            console.log("Deploying new DAI contract...")

            const token = faucetAssets[1]
            const DAIAddress = await tokenService.deployToken(
              obsidionDeployer,
              token.name,
              token.symbol,
              token.decimals,
            )
            contractService.setContractAddress("DAI", DAIAddress)
          }

          if (!storedETHAddress) {
            // Only deploy if we're at the right phase AND contracts don't exist
            if (initPhase < 3) return

            console.log("Deploying new ETH contract...")

            const token = faucetAssets[0]
            const ETHAddress = await tokenService.deployToken(
              obsidionDeployer,
              token.name,
              token.symbol,
              token.decimals,
            )
            contractService.setContractAddress("ETH", ETHAddress)
          }

          setIsFaucetInitialized(true)
        } else {
          setIsFaucetInitialized(true)
        }
      } catch (err) {
        console.error("Dripper initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isFaucetInitialized) {
      initializeFaucet()
    }
  }, [pxe, aztecNode, initPhase, contractService, obsidionDeployer])

  useEffect(() => {
    const initializeAuthenticatorModules = async () => {
      if (
        !pxe ||
        !aztecNode ||
        !contractService ||
        !obsidionDeployer ||
        !webAuthnAuthenticatorService ||
        !devModeAuthenticatorService
      )
        return

      try {
        const storedWebauthnModuleAddress = await contractService.getContractAddress(
          "webauthnModule",
        )
        const storedDevModuleAddress = await contractService.getContractAddress("devModule")

        if (!storedWebauthnModuleAddress || !storedDevModuleAddress) {
          // Only deploy if we're at the right phase AND contracts don't exist
          if (initPhase < 4 || !isFaucetInitialized) return

          console.log("Deploying new Authenticator Module contracts...")

          if (!storedWebauthnModuleAddress) {
            try {
              const webauthnModuleAddress = await webAuthnAuthenticatorService.getModuleAddress()
              if (!webauthnModuleAddress) {
                console.error("Webauthn module address not found")
                return
              }
            } catch (err) {
              console.error("Webauthn module initialization failed:", err)
              return
            }
          }

          if (!storedDevModuleAddress) {
            try {
              const devModuleAddress = await devModeAuthenticatorService.getModuleAddress()
              if (!devModuleAddress) {
                console.error("Dev module address not found")
                return
              }
            } catch (err) {
              console.error("Dev module initialization failed:", err)
              return
            }
          }

          setIsAuthenticatorModulesInitialized(true)
        if (!storedDripperAddress || !storedUSDCAddress || !storedDAIAddress || !storedETHAddress) {
          if (!storedDripperAddress) {
            // Only deploy if we're at the right phase AND contract doesn't exist
            if (initPhase < 3) return

            console.log("Deploying new Dripper contract...")
            const options = await getPaymentOptions(true)
            const { DripperContract } = await import(
              "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Dripper"
            )
            const dripper = await DripperContract.deploy(obsidionDeployer).send(options).deployed()

            contractService.setContractAddress("tokenDripper", dripper.address)
          }

          const tokenService = new TokenService(pxe, aztecNode, obsidionDeployer)

          if (!storedUSDCAddress) {
            // Only deploy if we're at the right phase AND contracts don't exist
            if (initPhase < 3) return

            console.log("Deploying new USDC contract...")

            const token = faucetAssets[2]
            const USDCAddress = await tokenService.deployToken(
              obsidionDeployer,
              token.name,
              token.symbol,
              token.decimals,
            )
            contractService.setContractAddress("USDC", USDCAddress)
          }

          if (!storedDAIAddress) {
            // Only deploy if we're at the right phase AND contracts don't exist
            if (initPhase < 3) return

            console.log("Deploying new DAI contract...")

            const token = faucetAssets[1]
            const DAIAddress = await tokenService.deployToken(
              obsidionDeployer,
              token.name,
              token.symbol,
              token.decimals,
            )
            contractService.setContractAddress("DAI", DAIAddress)
          }

          if (!storedETHAddress) {
            // Only deploy if we're at the right phase AND contracts don't exist
            if (initPhase < 3) return

            console.log("Deploying new ETH contract...")

            const token = faucetAssets[0]
            const ETHAddress = await tokenService.deployToken(
              obsidionDeployer,
              token.name,
              token.symbol,
              token.decimals,
            )
            contractService.setContractAddress("ETH", ETHAddress)
          }

          setIsFaucetInitialized(true)
        } else {
          setIsFaucetInitialized(true)
        }
      } catch (err) {
        console.error("Dripper initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isFaucetInitialized) {
      initializeFaucet()
    }
  }, [pxe, aztecNode, initPhase, contractService, obsidionDeployer])

  useEffect(() => {
    const initializeAuthenticatorModules = async () => {
      if (
        !pxe ||
        !aztecNode ||
        !contractService ||
        !obsidionDeployer ||
        !webAuthnAuthenticatorService ||
        !devModeAuthenticatorService
      )
        return

      try {
        const storedWebauthnModuleAddress = await contractService.getContractAddress(
          "webauthnModule",
        )
        const storedDevModuleAddress = await contractService.getContractAddress("devModule")

        if (!storedWebauthnModuleAddress || !storedDevModuleAddress) {
          // Only deploy if we're at the right phase AND contracts don't exist
          if (initPhase < 4 || !isFaucetInitialized) return

          console.log("Deploying new Authenticator Module contracts...")

          if (!storedWebauthnModuleAddress) {
            try {
              const webauthnModuleAddress = await webAuthnAuthenticatorService.getModuleAddress()
              if (!webauthnModuleAddress) {
                console.error("Webauthn module address not found")
                return
              }
            } catch (err) {
              console.error("Webauthn module initialization failed:", err)
              return
            }
          }

          if (!storedDevModuleAddress) {
            try {
              const devModuleAddress = await devModeAuthenticatorService.getModuleAddress()
              if (!devModuleAddress) {
                console.error("Dev module address not found")
                return
              }
            } catch (err) {
              console.error("Dev module initialization failed:", err)
              return
            }
          }

          setIsAuthenticatorModulesInitialized(true)
        } else {
          // Contracts already exist, mark as initialized
          setIsAuthenticatorModulesInitialized(true)
          // Contracts already exist, mark as initialized
          setIsAuthenticatorModulesInitialized(true)
        }
      } catch (err) {
        console.error("Dripper initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isAuthenticatorModulesInitialized) {
      initializeAuthenticatorModules()
    if (!isAuthenticatorModulesInitialized) {
      initializeAuthenticatorModules()
    }
  }, [
    pxe,
    aztecNode,
    initPhase,
    isFaucetInitialized,
    contractService,
    obsidionDeployer,
    webAuthnAuthenticatorService,
    devModeAuthenticatorService,
  ])
  }, [
    pxe,
    aztecNode,
    initPhase,
    isFaucetInitialized,
    contractService,
    obsidionDeployer,
    webAuthnAuthenticatorService,
    devModeAuthenticatorService,
  ])

  const handleSwitchNetwork = async () => {
    const network = await NetworkStorage.getNetwork()
    if (network.type === NETWORK.TESTNET) {
      await NetworkStorage.switchNetwork(DEFAULT_SANDBOX_NAME)
    } else {
      await NetworkStorage.switchNetwork(DEFAULT_TESTNET_NAME)
    }
    window.location.reload()
  }

  useEffect(() => {
    if (error === "Failed to execute 'get' on 'IDBObjectStore': The transaction is not active.") {
      window.location.reload()
    }
  }, [error])


  useEffect(() => {
    if (error === "Failed to execute 'get' on 'IDBObjectStore': The transaction is not active.") {
      window.location.reload()
    }
  }, [error])

  if (error) {
    return <div>Error initializing app: {error}</div>
  }

  if (currentNetwork && currentNetwork?.type == NETWORK.SANDBOX && initPhase !== 5) {
  if (currentNetwork && currentNetwork?.type == NETWORK.SANDBOX && initPhase !== 5) {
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
              {showProgressBar ? (
                <>
                  <div className="flex flex-col items-center justify-center space-y-2">
                    <div className="flex items-center justify-center space-x-4">
                      <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-black dark:border-purple-500" />
                      <h2 className="text-2xl font-bold text-black dark:text-white">
                        Initializing Obsidion on Sandbox...
                      </h2>
                    </div>
                    <p className="text-xs text-white dark:text-gray-400 text-center">
                      *This may take more than a minute
                    </p>
                  </div>

                  {/* Progress Bar */}
                  <div className="flex flex-col items-center space-y-2 w-80">
                    <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2.5">
                      <div
                        className="bg-purple-600 dark:bg-purple-500 h-2.5 rounded-full transition-all duration-300 ease-out"
                        style={{ width: `${(initPhase / 5) * 100}%` }}
                      ></div>
                    </div>
                    <p className="text-sm text-gray-600 dark:text-gray-400">{initPhase} / 5</p>
                  </div>
                  <div className="mt-4 flex flex-col items-center justify-center space-y-6">
                    <h2 className="text-white">
                      {initPhase === 1
                        ? "1. Setting up fee payment infra and bridging Fee Juice..."
                        : initPhase === 2
                        ? "2. Setting up email and identity registry..."
                        : initPhase === 3
                        ? "3. Setting up faucet and pay-to-email features..."
                        : initPhase === 4
                        ? "4. Setting up authenticator modules..."
                        : "5. Done!"}
                    </h2>
                  </div>
                </>
              ) : (
                <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-black dark:border-purple-500" />
              )}
              {showProgressBar ? (
                <>
                  <div className="flex flex-col items-center justify-center space-y-2">
                    <div className="flex items-center justify-center space-x-4">
                      <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-black dark:border-purple-500" />
                      <h2 className="text-2xl font-bold text-black dark:text-white">
                        Initializing Obsidion on Sandbox...
                      </h2>
                    </div>
                    <p className="text-xs text-white dark:text-gray-400 text-center">
                      *This may take more than a minute
                    </p>
                  </div>

                  {/* Progress Bar */}
                  <div className="flex flex-col items-center space-y-2 w-80">
                    <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2.5">
                      <div
                        className="bg-purple-600 dark:bg-purple-500 h-2.5 rounded-full transition-all duration-300 ease-out"
                        style={{ width: `${(initPhase / 5) * 100}%` }}
                      ></div>
                    </div>
                    <p className="text-sm text-gray-600 dark:text-gray-400">{initPhase} / 5</p>
                  </div>
                  <div className="mt-4 flex flex-col items-center justify-center space-y-6">
                    <h2 className="text-white">
                      {initPhase === 1
                        ? "1. Setting up fee payment infra and bridging Fee Juice..."
                        : initPhase === 2
                        ? "2. Setting up email and identity registry..."
                        : initPhase === 3
                        ? "3. Setting up faucet and pay-to-email features..."
                        : initPhase === 4
                        ? "4. Setting up authenticator modules..."
                        : "5. Done!"}
                    </h2>
                  </div>
                </>
              ) : (
                <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-black dark:border-purple-500" />
              )}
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
