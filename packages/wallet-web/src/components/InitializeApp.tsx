import { useEffect, useState } from "react"
import { usePXEContext } from "src/contexts"
import { deployAndFundFeeJuice } from "src/utils/deployFeeJuice"
import { getDefaultPXEURL } from "src/utils/constants"

export function InitializeApp({ children }: { children: React.ReactNode }) {
  const { pxe } = usePXEContext()
  const [isInitialized, setIsInitialized] = useState(false)
  const [error, setError] = useState<string>()

  // Check if we're in local development
  const isLocalDev = getDefaultPXEURL().includes("localhost")

  useEffect(() => {
    const initialize = async () => {
      try {
        // Only initialize if we're in local development
        if (isLocalDev && pxe) {
          const storedFeeJuiceAddress = localStorage.getItem("feeJuiceAddress")
          const storedObsidianAddress = localStorage.getItem("obsidianAddress")

          if (!storedFeeJuiceAddress || !storedObsidianAddress) {
            await deployAndFundFeeJuice(pxe)
          }
          setIsInitialized(true)
        }
      } catch (err) {
        console.error("Failed to initialize app:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (pxe && !isInitialized) {
      initialize()
    }
  }, [pxe, isLocalDev])

  // If not in local development, just render children
  if (!isLocalDev) {
    return <>{children}</>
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

  return <>{children}</>
} 