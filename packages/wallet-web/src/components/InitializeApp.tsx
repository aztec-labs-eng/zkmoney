import { useEffect, useState } from "react"
import { usePXEContext } from "src/contexts"
import { AddressGetter } from "src/utils/AddressGetter"
import { createFeeJuiceDeployer } from "src/utils/deployers/deployFeeJuice"
import { createEmailRegistryDeployer } from "src/utils/deployers/deployEmailRegistry"

function InitializeAppContent({ children }: { children: React.ReactNode }) {
  const { pxe } = usePXEContext()
  const [isInitialized, setIsInitialized] = useState(false)
  const [error, setError] = useState<string>()

  //Purpose of this is to initialise the app for local development to deploy the fee juice and and associated accounts to the sandbox/ environment.
  // Check if we're in local development
  useEffect(() => {
    const initialize = async () => {
      if (!pxe) return
      const addressGetter = new AddressGetter()

      try {
        // fetch address regardless of whether we're in prod or not
        // if undefined, initialize everything
        const storedFpcAddress = addressGetter.getFpcAddress()

        if (!storedFpcAddress) {
          console.log("Deploying new FeeJuice contract...")
          const feeJuiceDeployer = await createFeeJuiceDeployer(pxe)
          const { fpcAddress, feeJuiceContract, obsidionAccount } =
            await feeJuiceDeployer.deployAndFundFeeJuice()

          console.log("Deployment complete, setting contract in context:", {
            fpcAddress: fpcAddress.toString(),
            contractAddress: feeJuiceContract.address.toString(),
            obsidionAddress: obsidionAccount.getAddress().toString(),
          })

          console.log("Deploying new Email Registry contract...")
          const emailRegistryDeployer = await createEmailRegistryDeployer(pxe)
          const { emailRegistryAddress, emailRegistry } = await emailRegistryDeployer.deployAndInitialize()

          console.log("Email Registry deployment complete:", {
            emailRegistryAddress,
            contractAddress: emailRegistry.address.toString(),
          })
        } else {
          console.log("Using existing contract addresses")
        }
        setIsInitialized(true)
      } catch (err) {
        console.error("Initialization failed:", err)
        setError(err instanceof Error ? err.message : "Failed to initialize app")
      }
    }

    if (!isInitialized) {
      initialize()
    }
  }, [pxe, isInitialized])

  if (error) {
    return <div>Error initializing app: {error}</div>
  }

  if (!isInitialized) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-white dark:bg-black">
        <div className="flex flex-col items-center justify-center space-y-12">
          <div className="flex flex-col items-center justify-center space-y-4">
            <h2 className="text-2xl font-bold text-black dark:text-white">
              Initializing Obsidion...
            </h2>
            <p className="text-black dark:text-white text-center">
              Setting up fee payment infra and bridging Fee Juice. This may take a few minutes...
            </p>
          </div>
          <div className="animate-spin rounded-full h-20 w-20 border-b-2 border-black dark:border-purple-500" />
        </div>
      </div>
    )
  }

  return children
}

export function InitializeApp({ children }: { children: React.ReactNode }) {
  return <InitializeAppContent>{children}</InitializeAppContent>
}
