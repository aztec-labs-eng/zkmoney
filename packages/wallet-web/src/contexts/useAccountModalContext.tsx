import { createContext, useContext, ReactNode, useState, useEffect, useRef } from "react"
import { useLocation } from "react-router-dom"
import { AccountCreate } from "../components/modals/AccountCreate"
import { useAccountContext } from "./useAccountContext"
import { NETWORK, NetworkStorage } from "src/backend"
import { useObsidionDeployerContext } from "./useObsidionDeployerContext"

interface AccountModalContextProps {
  showAccountCreateModal: () => void
}

const AccountModalContext = createContext<AccountModalContextProps | undefined>(undefined)

export const useAccountModal = () => {
  const context = useContext(AccountModalContext)
  if (!context) {
    throw new Error("useAccountModal must be used within AccountModalProvider")
  }
  return context
}

let refreshed = false

export const AccountModalProvider = ({ children }: { children: ReactNode }) => {
  const { accountExists } = useAccountContext()
  const { obsidionDeployer } = useObsidionDeployerContext()
  const [accountCreateModalOpen, setAccountCreateModalOpen] = useState<boolean>(false)
  const location = useLocation()

  // Keep track of routes where the user has dismissed the modal
  const dismissedRoutes = useRef<Set<string>>(new Set())

  // Track the previous route to detect navigation
  const prevRouteRef = useRef<string | null>(null)

  // Only handle route changes, not initialization
  useEffect(() => {
    // Skip if we're still initializing or on the home page
    if (accountExists === undefined || accountExists === true) {
      return
    }

    const currentNetwork = NetworkStorage.getNetworkSync()
    if (currentNetwork.type === NETWORK.SANDBOX && !currentNetwork.isInitialized) {
      return
    }

    if (!obsidionDeployer) {
      return
    }

    const currentPath = location.pathname
    const isNewRoute = currentPath !== prevRouteRef.current && prevRouteRef.current !== null
    const hasBeenDismissedOnThisRoute = dismissedRoutes.current.has(currentPath)

    // Only show modal on navigation to new routes (not including initial load)
    if ((isNewRoute && !hasBeenDismissedOnThisRoute) || !refreshed) {
      refreshed = true
      setAccountCreateModalOpen(true)
    }

    // Update previous route ref
    prevRouteRef.current = currentPath
  }, [accountExists, location.pathname, obsidionDeployer])

  const handleCloseModal = () => {
    // Track that the modal was dismissed on this route
    dismissedRoutes.current.add(location.pathname)
    setAccountCreateModalOpen(false)
  }

  // Function to show the modal and reset the dismissed state
  const showAccountCreateModal = () => {
    // Clear all dismissed routes
    dismissedRoutes.current.clear()
    setAccountCreateModalOpen(true)
  }

  return (
    <AccountModalContext.Provider value={{ showAccountCreateModal }}>
      <AccountCreate opened={accountCreateModalOpen} onClose={handleCloseModal} />
      {children}
    </AccountModalContext.Provider>
  )
}
