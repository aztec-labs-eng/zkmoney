import { useEffect, useState } from "react"
import { DEFAULT_CONTRACTS } from "@obsidion/sdk"
import {
  NetworkStorage,
  NETWORK,
  DEFAULT_SANDBOX_NAME,
  DEFAULT_TESTNET_NAME,
  useAztecContext,
  useContractServiceContext,
  useNetworks,
} from "@obsidion/front-core"

function InitializeAppContent({ children }: { children: React.ReactNode }) {
  // hooks
  const { obsidionWallet, networkStatus, currentNetwork } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const { handleResetNetwork } = useNetworks()

  // state
  const [isInitialized, setIsInitialized] = useState(false)
  const [error, setError] = useState<string>()
  const [showProgressBar, setShowProgressBar] = useState(false)

  // Show progress bar after delay
  useEffect(() => {
    const timer = setTimeout(() => {
      setShowProgressBar(true)
    }, 2500)

    return () => clearTimeout(timer)
  }, [])

  // Initialize app - just validate contracts exist
  useEffect(() => {
    const initializeApp = async () => {
      if (!obsidionWallet || !contractService || !currentNetwork) return

      try {
        // For both testnet and sandbox, contracts are pre-deployed by the backend
        if (currentNetwork.type === NETWORK.TESTNET) {
          console.log("Testnet detected - contracts are pre-deployed")
        } else {
          console.log("Sandbox detected - contracts should be deployed via 'pnpm initialize:sandbox'")

          // Quick check that the sponsored FPC exists (required for default payment options)
          const sponsorFPC = await contractService.getContractAddress(
            DEFAULT_CONTRACTS.sponsorFPC,
          )

          if (!sponsorFPC) {
            throw new Error(
              "Sponsored FPC not found. Please run 'pnpm initialize:sandbox' in packages/backend/fees to deploy contracts first.",
            )
          }

          console.log("✅ Sponsored FPC deployed - wallet ready to use")
        }

        // Mark as initialized - contract registration will happen lazily when services use them
        setIsInitialized(true)
        currentNetwork.isInitialized = true
        await NetworkStorage.get().updateNetwork(currentNetwork.name, currentNetwork)
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isInitialized) {
      initializeApp()
    }
  }, [isInitialized, obsidionWallet, currentNetwork, contractService])

  const handleSwitchNetwork = async () => {
    const network = await NetworkStorage.get().getNetwork()
    if (network.type === NETWORK.TESTNET) {
      await NetworkStorage.get().switchNetwork(DEFAULT_SANDBOX_NAME)
    } else {
      await NetworkStorage.get().switchNetwork(DEFAULT_TESTNET_NAME)
    }
    window.location.reload()
  }

  const resetNetwork = async () => {
    const message = `Are you sure you want to reset all data for Sandbox? This will clear all accounts, balances, tokens, and contacts for this network.`

    if (window.confirm(message)) {
      const success = await handleResetNetwork()
      if (success) {
        window.location.reload()
      }
    } else {
      console.log("handleResetNetwork: User cancelled")
    }
  }

  useEffect(() => {
    if (
      error === "Failed to execute 'get' on 'IDBObjectStore': The transaction is not active." ||
      error === "Failed to execute 'put' on 'IDBObjectStore': The transaction is not active." ||
      error === "Failed to execute 'put' on 'IDBObjectStore': The transaction has finished."
    ) {
      window.location.reload()
    }
  }, [error])

  if (error) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-white dark:bg-black">
        <div className="flex flex-col items-center justify-center space-y-4 text-center max-w-2xl px-4">
          <div className="text-red-600 dark:text-red-400 text-lg font-medium">
            Error initializing app
          </div>
          <div className="text-gray-600 dark:text-gray-400 text-sm whitespace-pre-wrap">
            {error}
          </div>
          {error.includes("pnpm initialize:sandbox") && (
            <div className="mt-4 p-4 bg-gray-100 dark:bg-gray-800 rounded-lg">
              <p className="text-sm text-gray-700 dark:text-gray-300 font-mono">
                cd packages/backend/fees && pnpm initialize:sandbox
              </p>
            </div>
          )}
          <button
            onClick={() => window.location.reload()}
            className="mt-4 px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700"
          >
            Reload Page
          </button>
        </div>
      </div>
    )
  }

  if (currentNetwork && currentNetwork?.type == NETWORK.SANDBOX && !isInitialized) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-white dark:bg-black">
        <div className="flex flex-col items-center justify-center space-y-8">
          {networkStatus === "unstable" ? (
            <>
              <h3 className="text-2xl font-bold text-black dark:text-white">
                PXE might be down. Please check the status of{" "}
                {currentNetwork && currentNetwork.type}.
              </h3>

              <div className="flex items-center justify-center space-x-4">
                {currentNetwork && currentNetwork.type === NETWORK.SANDBOX && (
                  <button
                    className="text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap px-4 py-2 text-sm font-medium"
                    onClick={resetNetwork}
                  >
                    Reset Sandbox Storage
                  </button>
                )}

                <button
                  className="text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap px-4 py-2 text-sm font-medium"
                  onClick={async () => {
                    await handleSwitchNetwork()
                    window.location.reload()
                  }}
                >
                  Switch Network to{" "}
                  {currentNetwork && currentNetwork.type === NETWORK.TESTNET
                    ? NETWORK.SANDBOX
                    : NETWORK.TESTNET}
                </button>
              </div>
            </>
          ) : (
            <>
              {showProgressBar && (
                <div className="flex flex-col items-center justify-center space-y-4">
                  <div className="flex items-center justify-center space-x-4">
                    <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-purple-600 dark:border-purple-500" />
                    <h2 className="text-2xl font-bold text-black dark:text-white">
                      Loading Obsidion...
                    </h2>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    )
  }

  return <>{children}</>
}

export function InitializeApp({ children }: { children: React.ReactNode }) {
  return <InitializeAppContent>{children}</InitializeAppContent>
}
