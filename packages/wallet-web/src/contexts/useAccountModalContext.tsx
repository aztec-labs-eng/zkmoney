import { createContext, useContext, ReactNode, useState, useEffect, useRef } from "react"
import { useLocation } from "react-router-dom"
import { AccountCreate } from "../components/modals/AccountCreate"
import { useAccountContext } from "./useAccountContext"

interface AccountModalContextProps {
  showAccountCreateModal: () => void;
}

const AccountModalContext = createContext<AccountModalContextProps | undefined>(undefined);

export const useAccountModal = () => {
  const context = useContext(AccountModalContext);
  if (!context) {
    throw new Error("useAccountModal must be used within AccountModalProvider");
  }
  return context;
};

export const AccountModalProvider = ({ children }: { children: ReactNode }) => {
  const { accountExists } = useAccountContext()
  const [accountCreateModalOpen, setAccountCreateModalOpen] = useState<boolean>(false)
  const location = useLocation()
  
  // Keep track of routes where the user has dismissed the modal
  const dismissedRoutes = useRef<Set<string>>(new Set());
  
  // Track the previous route to detect navigation
  const prevRouteRef = useRef<string | null>(null);

  // Check on mount and whenever location or accountExists changes
  useEffect(() => {
    // Show modal if no account exists AND either:
    // 1. We've navigated to a new route
    // 2. This is the initial route and it hasn't been dismissed before
    const currentPath = location.pathname;
    const isNewRoute = currentPath !== prevRouteRef.current;
    
    if (accountExists === false) {
      const hasBeenDismissedOnThisRoute = dismissedRoutes.current.has(currentPath);
      
      if (isNewRoute && !hasBeenDismissedOnThisRoute) {
        setAccountCreateModalOpen(true);
      }
    }
    
    // Update previous route ref
    prevRouteRef.current = currentPath;
  }, [accountExists, location.pathname]);

  const handleCloseModal = () => {
    // Track that the modal was dismissed on this route
    dismissedRoutes.current.add(location.pathname);
    setAccountCreateModalOpen(false);
  };
  
  // Function to show the modal and reset the dismissed state
  const showAccountCreateModal = () => {
    // Clear all dismissed routes
    dismissedRoutes.current.clear();
    setAccountCreateModalOpen(true);
  };

  return (
    <AccountModalContext.Provider value={{ showAccountCreateModal }}>
      <AccountCreate
        opened={accountCreateModalOpen}
        onClose={handleCloseModal}
      />
      {children}
    </AccountModalContext.Provider>
  )
} 