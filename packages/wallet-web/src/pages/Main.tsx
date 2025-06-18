import { useState, useEffect } from "react"
import { useLocation, Outlet } from "react-router-dom"
import {
  NavBar,
  Header,
  DappExplorer,
  AddressBook,
  Settings,
  AssetDetails,
  Transactions,
  Home,
  Footer,
  UnlockWithPasskey,
  NoteDiscovery,
  InitializeApp,
  EmailPayments,
  GetInfo,
  Identity,
  Recovery,
  TestnetResetConfirmation,
} from "src/components"
import { TransactionToastContainer } from "src/components/Transactions/TransactionToastContainer"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import {
  useAccountContext,
  useAssetContext,
  useNetworkContext,
  useUIConfigContext,
} from "src/contexts"
import cn from "classnames"
// import { useDeployedAddresses } from "src/hooks/useDeployedAddresses"

export function Main() {
  const { showUnlockModal } = useAccountContext()
  const { currentNetwork, pxe } = useNetworkContext()
  const { selectedAsset, saveSelectedAsset } = useAssetContext()
  const { isHeaderOpen, isDarkMode, selectedPage, updateSelectedPage, updateSelectedAction } =
    useUIConfigContext()
  const [isSidebarOpen, setIsSidebarOpen] = useState(true)
  const location = useLocation()

  // Get the global transaction queue service
  const transactionQueueService = TransactionQueueService.getInstance()

  // Use the deployed addresses hook to automatically update addresses when network changes
  // const {
  //   addresses,
  //   isLoading: addressesLoading,
  //   error: addressesError,
  //   showResetModal,
  //   deployerChangeInfo,
  //   handleConfirmReset,
  //   handleCancelReset
  // } = useDeployedAddresses()

  // Update selectedPage based on URL path
  useEffect(() => {
    const path = location.pathname.substring(1)
    updateSelectedPage(path || "")
  }, [location.pathname, updateSelectedPage])

  // Log address updates for debugging
  // useEffect(() => {
  //   if (addressesError && pxe) {
  //     console.error("Failed to load deployed addresses:", addressesError)
  //   } else if (!addressesLoading && addresses) {
  //     console.log("Deployed addresses updated for network:", currentNetwork?.name, addresses)
  //   }
  // }, [addresses, addressesLoading, addressesError, currentNetwork?.name, pxe])

  return (
    // InitializeApp only deploys fee juice in local development
    <InitializeApp>
      <div className="flex h-screen overflow-y-hidden bg-gray-50 dark:bg-gray-800">
        <UnlockWithPasskey opened={showUnlockModal} />
        {/* <TestnetResetConfirmation
          isOpen={showResetModal}
          onConfirm={handleConfirmReset}
          onCancel={handleCancelReset}
          oldDeployerAddress={deployerChangeInfo?.oldDeployer}
          newDeployerAddress={deployerChangeInfo?.newDeployer}
          networkName={currentNetwork?.name}
        /> */}
        {/* Nav bar at left side */}
        <NavBar
          isSidebarOpen={isSidebarOpen}
          setIsSidebarOpen={setIsSidebarOpen}
          saveSelectedAsset={saveSelectedAsset}
        />
        {/* Main Content */}
        <div
          className={cn(
            "flex-1 flex flex-col overflow-y-hidden",
            isDarkMode ? "bg-gradient-to-tr from-[#0c0c0c] to-[#191919]" : "bg-primary/5",
          )}
        >
          {/* Header */}
          {isHeaderOpen === true && (
            <Header isSidebarOpen={isSidebarOpen} setIsSidebarOpen={setIsSidebarOpen} />
          )}
          <div className="flex flex-col h-full overflow-y-auto">
            <div className="flex flex-col">
              {/* Content - Conditionally render based on selectedPage */}
              {!selectedPage && <Home />}
              {selectedPage === "transactions" && <Transactions />}
              {selectedPage === "apps" && <DappExplorer />}
              {selectedPage === "addressbook" && <AddressBook />}
              {selectedPage === "settings" && <Settings />}
              {selectedPage === "email_payments" && <EmailPayments />}
              {selectedPage === "identity" && <Identity />}
              {selectedPage === "recovery" && <Recovery />}
              {selectedPage === "note_discovery" && <NoteDiscovery />}
              {selectedPage === "getinfo" && <GetInfo />}

              {/* React Router outlet (not used, but needed for routing to work) */}
              <div style={{ display: "none" }}>
                <Outlet />
              </div>
            </div>
            <div className="mt-auto">
              <Footer isDarkMode={isDarkMode} />
            </div>
          </div>

          {selectedAsset && (
            <AssetDetails
              onClose={() => {
                saveSelectedAsset(undefined)
                updateSelectedAction(undefined)
              }}
            />
          )}
        </div>

        {/* Global Toast Container with portal styling to keep it above everything */}
        <div className="fixed bottom-8 right-8 z-[9999] pointer-events-none">
          <div className="pointer-events-auto">
            <TransactionToastContainer transactionQueueService={transactionQueueService} />
          </div>
        </div>
      </div>
    </InitializeApp>
  )
}
