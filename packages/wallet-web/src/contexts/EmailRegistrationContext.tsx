import { createContext, useContext, ReactNode, useState, useCallback } from "react"
import { TxExecutionRequest } from "@aztec/aztec.js"
import {
  EmailStorage,
  TransactionQueueService,
  TransactionService,
  ObsidionAccountWalletWithKey,
  JwtInput,
} from "src/backend"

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

  const registerEmailInBackground = useCallback(
    async (
      obsidionAccount: ObsidionAccountWalletWithKey,
      processedJwt: JwtInput,
      preEmailHash: bigint,
      subHash: bigint,
      emailRegistryService: any,
      email: string,
      emailTxRequest: TxExecutionRequest,
    ) => {
      setIsRegisteringEmail(true)
      setEmailRegistrationError(null)

      const queueService = TransactionQueueService.getInstance()
      const actionType = "Register Email"
      const newQueueId = queueService.addToQueue(`${actionType} in Registry`, 240000)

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

        TransactionService.createEmailRegistryTransaction(newQueueId, txHash, actionType, email)

        queueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)

        // Return txHash and queueId immediately after transaction is submitted
        // The rest of the processing continues in the background
        ;(async () => {
          try {
            const result = await resultPromise.txPromise

            // Update status to completed
            queueService.updateStatus(newQueueId, "success", 100, undefined, result.txHash)

            // Update transaction with completion information
            TransactionService.updateTransactionCompletion(newQueueId, "success", Date.now())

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
            queueService.updateStatus(
              newQueueId,
              "failed",
              100,
              err instanceof Error ? err.message : "Unknown error",
            )
            TransactionService.updateTransactionCompletion(newQueueId, "failed", Date.now())

            console.error("Failed to register email: ", err)
            setEmailRegistrationError(
              `Failed to register email: ${err instanceof Error ? err.message : "Unknown error"}`,
            )
          } finally {
            setIsRegisteringEmail(false)
          }
        })()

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
