import {
  createContext,
  useContext,
  ReactNode,
  useState,
  useEffect,
  useRef,
  useCallback,
} from "react"
import { useLocation } from "react-router-dom"
import { TxExecutionRequest } from "@aztec/aztec.js"
import { AccountCreate } from "src/components"
import {
  useAccountContext,
  TransactionService,
  NETWORK,
  NetworkStorage,
  getEstTime,
  EmailAction,
  EmailStorage,
} from "@obsidion/front-core"
import {
  ObsidionAccountWalletWithKey,
  JwtInput,
  EmailRegistryService,
  QueueStatus,
} from "@obsidion/sdk"

interface AccountCreateModalContextProps {
  showAccountCreateModal: () => void
  registerEmailInBackground: (
    obsidionAccount: ObsidionAccountWalletWithKey,
    processedJwt: JwtInput,
    preEmailHash: bigint,
    subHash: bigint,
    emailRegistryService: any,
    email: string,
    emailTxRequest: TxExecutionRequest,
  ) => Promise<{ txHash: string; queueId: string }>
  isRegisteringEmail: boolean
  emailRegistrationError: string | null
  clearEmailRegistrationError: () => void
}

const AccountCreateModalContext = createContext<AccountCreateModalContextProps | undefined>(
  undefined,
)

export const useAccountCreateModal = () => {
  const context = useContext(AccountCreateModalContext)
  if (!context) {
    throw new Error("useAccountCreateModal must be used within AccountCreateModalProvider")
  }
  return context
}

let refreshed = false

export const AccountCreateModalProvider = ({ children }: { children: ReactNode }) => {
  const { accountExists } = useAccountContext()
  const [accountCreateModalOpen, setAccountCreateModalOpen] = useState<boolean>(false)
  const location = useLocation()

  // Email registration state
  const [isRegisteringEmail, setIsRegisteringEmail] = useState(false)
  const [emailRegistrationError, setEmailRegistrationError] = useState<string | null>(null)
  const transactionService = TransactionService.getInstance()

  // Keep track of routes where the user has dismissed the modal
  const dismissedRoutes = useRef<Set<string>>(new Set())

  // Track the previous route to detect navigation
  const prevRouteRef = useRef<string | null>(null)

  // Only handle route changes, not initialization
  useEffect(() => {
    const init = async () => {
      // Skip if we're still initializing or on the home page
      if (accountExists !== false) {
        return
      }

      const currentNetwork = await NetworkStorage.get().getNetwork()
      if (currentNetwork.type === NETWORK.SANDBOX && !currentNetwork.isInitialized) {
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
    }
    init()
  }, [accountExists, location.pathname])

  const handleCloseModal = () => {
    // Track that the modal was dismissed on this route
    dismissedRoutes.current.add(location.pathname)
    setAccountCreateModalOpen(false)
  }

  // Function to show the modal and reset the dismissed state
  const showAccountCreateModal = async () => {
    console.log("setAccountCreateModalOpen 2")

    const currentNetwork = await NetworkStorage.get().getNetwork()
    if (!currentNetwork.isInitialized) return
    // Clear all dismissed routes
    dismissedRoutes.current.clear()
    setAccountCreateModalOpen(true)
  }

  const registerEmailInBackground = useCallback(
    async (
      obsidionAccount: ObsidionAccountWalletWithKey,
      processedJwt: JwtInput,
      preEmailHash: bigint,
      subHash: bigint,
      emailRegistryService: EmailRegistryService,
      email: string,
      emailTxRequest: TxExecutionRequest,
    ) => {
      setIsRegisteringEmail(true)
      setEmailRegistrationError(null)

      const actionType = "Register Email"
      const newQueueId = await transactionService.startTrackingTx(
        actionType,
        await getEstTime(240000),
        emailRegistryService,
      )

      try {
        // Register email
        const resultPromise = await emailRegistryService.registerEmail(
          obsidionAccount,
          processedJwt,
          preEmailHash,
          subHash,
          undefined,
          emailTxRequest,
        )

        const txHash = await resultPromise.txHash
        transactionService.recordTransaction(newQueueId, txHash, EmailAction.Register, {
          email,
        })
        try {
          const result = await resultPromise.txPromise

          // Complete the transaction
          transactionService.completeTransaction(newQueueId, QueueStatus.SUCCESS, result.txHash)

          console.log(
            "Saving email to cache for address:",
            obsidionAccount.getAddress().toString(),
            "email:",
            result.email,
          )
          await EmailStorage.get().saveEmailToCache(
            obsidionAccount.getAddress().toString(),
            result.email,
          )

          // Add the sub to the backend
          console.log("adding subhash to backend")
          await emailRegistryService.sendSubHashToBackend(preEmailHash, subHash)
        } catch (err) {
          transactionService.completeTransaction(
            newQueueId,
            QueueStatus.FAILED,
            undefined,
            err instanceof Error ? err.message : "Unknown error",
          )

          console.error("Failed to register email: ", err)
          setEmailRegistrationError(
            `Failed to register email: ${err instanceof Error ? err.message : "Unknown error"}`,
          )
        } finally {
          setIsRegisteringEmail(false)
        }

        // Return immediately with txHash and queueId
        return { txHash, queueId: newQueueId }
      } catch (err) {
        setIsRegisteringEmail(false)
        setEmailRegistrationError(
          `Failed to register email: ${err instanceof Error ? err.message : "Unknown error"}`,
        )
        throw err
      }
    },
    [],
  )

  const clearEmailRegistrationError = useCallback(() => {
    setEmailRegistrationError(null)
  }, [])

  return (
    <AccountCreateModalContext.Provider
      value={{
        showAccountCreateModal,
        registerEmailInBackground,
        isRegisteringEmail,
        emailRegistrationError,
        clearEmailRegistrationError,
      }}
    >
      <AccountCreate opened={accountCreateModalOpen} onClose={handleCloseModal} />
      {children}
    </AccountCreateModalContext.Provider>
  )
}
