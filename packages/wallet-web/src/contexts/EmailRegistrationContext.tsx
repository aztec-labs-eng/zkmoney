import { createContext, useContext, ReactNode, useState, useCallback } from "react"
import { TxExecutionRequest } from "@aztec/aztec.js"
import {
  EmailStorage,
  TransactionQueueManager,
  TransactionStore,
  ObsidionAccountWalletWithKey,
  JwtInput,
  EmailRegistryService,
  TransactionService,
  QueueStatus,
} from "src/backend"
import { EmailAction } from "src/hooks"

interface EmailRegistrationContextProps {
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

const EmailRegistrationContext = createContext<EmailRegistrationContextProps | undefined>(undefined)

export const EmailRegistrationProvider = ({ children }: { children: ReactNode }) => {
  const [isRegisteringEmail, setIsRegisteringEmail] = useState(false)
  const [emailRegistrationError, setEmailRegistrationError] = useState<string | null>(null)
  const transactionService = TransactionService.getInstance()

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
      const newQueueId = transactionService.startTrackingTx(
        actionType,
        240000,
        emailRegistryService,
        {
          email,
        },
      )

      try {
        // Register email
        const resultPromise = await emailRegistryService.registerEmail(
          obsidionAccount,
          processedJwt,
          preEmailHash,
          subHash,
          undefined,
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
          EmailStorage.saveEmailToCache(obsidionAccount.getAddress().toString(), result.email)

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
    <EmailRegistrationContext.Provider
      value={{
        registerEmailInBackground,
        isRegisteringEmail,
        emailRegistrationError,
        clearEmailRegistrationError,
      }}
    >
      {children}
    </EmailRegistrationContext.Provider>
  )
}

export const useEmailRegistration = () => {
  const context = useContext(EmailRegistrationContext)
  if (!context) {
    throw new Error("useEmailRegistration must be used within EmailRegistrationProvider")
  }
  return context
}
