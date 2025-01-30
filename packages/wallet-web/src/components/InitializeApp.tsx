import { useEffect, useState } from "react"
import { usePXEContext } from "src/contexts"
import { createFeeJuiceDeployer } from "src/utils/deployFeeJuice"
import { getDefaultPXEURL } from "src/utils/constants"
import { FeeJuiceProvider, useFeeJuice } from "src/contexts"

function InitializeAppContent({ children }: { children: React.ReactNode }) {
  const { pxe } = usePXEContext()
  const { setFeeJuiceContract } = useFeeJuice()
  const [isInitialized, setIsInitialized] = useState(false)
  const [error, setError] = useState<string>()

  // Check if we're in local development
  const isLocalDev = getDefaultPXEURL().includes("localhost")

  useEffect(() => {
    const initialize = async () => {
      try {
        if (isLocalDev && pxe) {
          console.log("Starting app initialization...")
          
          const storedFeeJuiceAddress = localStorage.getItem("feeJuiceAddress")
          const storedObsidianAddress = localStorage.getItem("obsidianAddress")

          console.log("Stored addresses:", {
            feeJuice: storedFeeJuiceAddress,
            obsidian: storedObsidianAddress,
          })

          if (!storedFeeJuiceAddress || !storedObsidianAddress) {
            console.log("Deploying new FeeJuice contract...")
            const deployer = await createFeeJuiceDeployer(pxe)
            const { feeJuiceContract, obsidionAccount } = await deployer.deployAndFundFeeJuice()
            
            console.log("Deployment complete, setting contract in context:", {
              contractAddress: feeJuiceContract.address.toString(),
              obsidionAddress: obsidionAccount.getAddress().toString(),
            })
            
            setFeeJuiceContract(feeJuiceContract, obsidionAccount)
          } else {
            console.log("Using existing contract addresses")
          }
          setIsInitialized(true)
        }
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (pxe && !isInitialized) {
      initialize()
    }
  }, [pxe, isLocalDev])

  if (!isLocalDev) {
    return children
  }

  if (error) {
    return <div>Error initializing app: {error}</div>
  }

  if (!isInitialized) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-gray-900" />
        <p className="mt-4">Initializing Obsidian...</p>
      </div>
    )
  }

  return children
}

export function InitializeApp({ children }: { children: React.ReactNode }) {
  return (
    <FeeJuiceProvider>
      <InitializeAppContent>{children}</InitializeAppContent>
    </FeeJuiceProvider>
  )
} 