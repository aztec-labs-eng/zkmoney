import { useState, useEffect, useCallback } from "react"
import { LastJwkIdUpdateStorage, TransactionService, EmailStorage } from "src/backend"
import { useAccountContext, useNetworkContext, useObsidionDeployerContext } from "src/contexts"
import {
  EmailRegistryService,
  JWK_UPDATE_INTERVAL,
  PublicKeyRegistry,
  ContractService,
  getPaymentOptions,
} from "@obsidion/kernel"
import { CredentialResponse } from "@react-oauth/google"
import { prepareJwtFromGoogle } from "@obsidion/kernel"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { AztecAddress } from "@aztec/aztec.js"

const backendUrl = import.meta.env.VITE_BACKEND_URL || "https://registry.obsidion.xyz/email"
const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID

export interface GoogleAuthResult {
  input: any
  subHash: any
  preEmailHash: any
  email: string
}

// Define a consistent interface for email lookup results
export interface EmailLookupResult {
  success: boolean
  message: string
  address?: string
  isChecking: boolean
}

export interface GoogleAuthResult {
  input: any
  subHash: any
  preEmailHash: any
  email: string
}

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const useEmail = (wait?: boolean) => {
  const { pxe, currentNetwork, aztecNode } = useNetworkContext()
  const { obsidionDeployer } = useObsidionDeployerContext()
  const [emailRegistryService, setEmailRegistryService] = useState<EmailRegistryService | null>(
    null,
  )
  const [nonce, setNonce] = useState("")
  const { kernelAccount } = useAccountContext()
  const [isProcessing, setIsProcessing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [queueId, setQueueId] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  useEffect(() => {
    const initEmailService = async () => {
      if (!pxe || !currentNetwork || !aztecNode || !obsidionDeployer) return

      try {
        const admin = obsidionDeployer
        if (!admin) return

        const networkId = currentNetwork.id

        const emailRegistryAddress = await ContractService.getInstance().getContractAddress(
          "emailRegistry",
        )
        let emailRegistryService
        if (!emailRegistryAddress) {
          emailRegistryService = new EmailRegistryService(
            admin,
            backendUrl,
            googleClientId,
            networkId,
          )
        } else {
          emailRegistryService = new EmailRegistryService(
            admin,
            backendUrl,
            googleClientId,
            networkId,
            emailRegistryAddress,
          )
        }

        setEmailRegistryService(emailRegistryService)
      } catch (error) {
        console.log("Error initializing email registry service", error)
      }
    }
    initEmailService()
  }, [pxe, aztecNode, currentNetwork, obsidionDeployer])

  // periodical check if jwik isn't expired and update jwk if expired
  useEffect(() => {
    const checkJwikExpiration = async () => {
      if (!emailRegistryService) return

      await (async () => {
        const lastUpdate = await LastJwkIdUpdateStorage.getLastJwkIdUpdateCheck()
        if (!lastUpdate) return

        const now = Date.now()

        if (lastUpdate && now - lastUpdate > JWK_UPDATE_INTERVAL) {
          await emailRegistryService.checkAndUpdateJWK_ID(kernelAccount)
          await LastJwkIdUpdateStorage.setLastJwkIdUpdateCheck(now)
        }
      })()
    }
    checkJwikExpiration()
  }, [emailRegistryService])

  useEffect(() => {
    const getNonce = async () => {
      if (!pxe) return
      const blockNumber = await pxe.getBlockNumber()
      setNonce(blockNumber.toString())
    }
    getNonce()
  }, [pxe])

  // Reusable function to process Google credential
  const processGoogleCredential = useCallback(
    async (credential: string): Promise<GoogleAuthResult | null> => {
      if (!credential) {
        setError("No credential received from Google")
        return null
      }

      try {
        const publicKeyRegistry = new PublicKeyRegistry()
        const processedResult = await prepareJwtFromGoogle(credential, publicKeyRegistry)

        // Map the returned fields to match our interface
        const result: GoogleAuthResult = {
          input: processedResult.input,
          subHash: processedResult.subHash,
          preEmailHash: processedResult.emailHash, // Map emailHash to preEmailHash
          email: processedResult.email,
        }

        return result
      } catch (err) {
        console.error("Error processing Google credential:", err)
        setError(
          `Failed to process Google login: ${err instanceof Error ? err.message : "Unknown error"}`,
        )
        return null
      }
    },
    [],
  )

  // Callback for handling Google login success for adding/changing email
  const handleAddEmailSuccess = useCallback(
    async (
      credentialResponse: CredentialResponse,
      isChangingEmail: boolean = false,
      currentEmail?: string,
    ) => {
      if (!emailRegistryService || !kernelAccount || !pxe) {
        setError("Email registry not initialized")
        return false
      }

      if (!credentialResponse.credential) {
        setError("No credential received from Google")
        return false
      }

      setIsProcessing(true)
      setError(null)
      setSuccess(false)

      try {
        const result = await processGoogleCredential(credentialResponse.credential)
        if (!result) return false

        const { input, subHash, preEmailHash, email } = result

        // Create transaction queue item
        const queueService = TransactionQueueService.getInstance()
        const actionType = isChangingEmail ? "Change Email" : "Register Email"
        const newQueueId = queueService.addToQueue(`${actionType} in Registry`, 240000)
        setQueueId(newQueueId)

        const paymentOptions = await getPaymentOptions(false)

        try {
          const txResult =
            isChangingEmail && currentEmail
              ? await emailRegistryService.changeEmail(
                  kernelAccount,
                  currentEmail,
                  input,
                  preEmailHash,
                  subHash,
                  paymentOptions,
                )
              : await emailRegistryService.registerEmail(
                  kernelAccount,
                  input,
                  preEmailHash,
                  subHash,
                  paymentOptions,
                )

          // Create transaction record
          const txHash = (await txResult.txHash).toString()
          TransactionService.createEmailRegistryTransaction(newQueueId, txHash, actionType, email)
          queueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)
          const finalResult = await txResult.txPromise

          // Update status to completed
          queueService.updateStatus(newQueueId, "success", 100, undefined, finalResult.txHash)

          // Update transaction with completion information
          TransactionService.updateTransactionCompletion(newQueueId, "success", Date.now())

          // Update email in local storage
          EmailStorage.saveEmailToCache(kernelAccount.getAddress().toString(), finalResult.email)

          setSuccess(true)
          return true
        } catch (err) {
          // Update status to failed
          queueService.updateStatus(
            newQueueId,
            "failed",
            100,
            err instanceof Error ? err.message : "Unknown error",
          )
          throw err
        }
      } catch (err) {
        console.error(isChangingEmail ? "Failed to change email:" : "Failed to add email:", err)
        setError(
          isChangingEmail
            ? "Failed to change email. Please try again."
            : "Failed to add email. Please try again.",
        )
        return false
      } finally {
        setIsProcessing(false)
      }
    },
    [emailRegistryService, kernelAccount, pxe, processGoogleCredential],
  )

  // Callback for handling Google login success for unlinking email
  const handleUnlinkEmailSuccess = useCallback(
    async (credentialResponse: CredentialResponse) => {
      if (!emailRegistryService || !kernelAccount || !pxe) {
        setError("Email registry not initialized")
        return false
      }

      if (!credentialResponse.credential) {
        setError("No credential received from Google")
        return false
      }

      setIsProcessing(true)
      setError(null)
      setSuccess(false)

      try {
        const result = await processGoogleCredential(credentialResponse.credential)
        if (!result) return false

        const { input, email } = result

        // Create transaction queue item
        const queueService = TransactionQueueService.getInstance()
        const newQueueId = queueService.addToQueue("Unlink Email from Registry", 240000)
        setQueueId(newQueueId)

        const paymentOptions = await getPaymentOptions(false)

        try {
          const txResult = await emailRegistryService.removeEmailWithProof(
            kernelAccount,
            input,
            paymentOptions,
          )

          // Create transaction record
          const txHash = (await txResult.txHash).toString()
          TransactionService.createEmailRegistryTransaction(
            newQueueId,
            txHash,
            "Remove Email",
            email,
          )
          queueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)
          const finalResult = await txResult.txPromise

          // Update status to completed
          queueService.updateStatus(newQueueId, "success", 100, undefined, finalResult.txHash)

          // Update transaction with completion information
          TransactionService.updateTransactionCompletion(newQueueId, "success", Date.now())

          // Check if the removed email is the same as the one stored for the current account
          const currentAccountAddress = kernelAccount.getAddress().toString()
          const storedEmail = EmailStorage.getRegisteredEmail(currentAccountAddress)

          if (storedEmail && storedEmail === email) {
            EmailStorage.removeEmailFromRegistry(currentAccountAddress)
          }

          setSuccess(true)
          return true
        } catch (err) {
          // Update status to failed
          queueService.updateStatus(
            newQueueId,
            "failed",
            100,
            err instanceof Error ? err.message : "Unknown error",
          )
          throw err
        }
      } catch (err) {
        console.error("Failed to unlink email:", err)
        setError("Failed to unlink email. Please try again.")
        return false
      } finally {
        setIsProcessing(false)
      }
    },
    [emailRegistryService, kernelAccount, pxe, processGoogleCredential],
  )

  // Callback for handling email removal
  const handleRemoveEmailSuccess = useCallback(
    async (email: string) => {
      if (!emailRegistryService || !kernelAccount || !pxe) {
        setError("Email registry not initialized")
        return false
      }

      setIsProcessing(true)
      setError(null)
      setSuccess(false)

      try {
        // Create transaction queue item
        const queueService = TransactionQueueService.getInstance()
        const actionType = "Remove Email"
        const newQueueId = queueService.addToQueue("Removing Email from Registry", 180000)
        setQueueId(newQueueId)

        const paymentOptions = await getPaymentOptions(false)

        try {
          const txResult = await emailRegistryService.removeEmail(
            kernelAccount,
            email,
            paymentOptions,
          )

          // Create transaction record
          const txHash = (await txResult.txHash).toString()
          TransactionService.createEmailRegistryTransaction(newQueueId, txHash, actionType, email)
          queueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)

          // Wait for transaction to be mined
          const finalResult = await txResult.txPromise

          if (!finalResult.txHash) {
            throw new Error("Failed to remove email")
          }

          // Update status to completed
          queueService.updateStatus(newQueueId, "success", 100, undefined, finalResult.txHash)

          // Update transaction with completion information
          TransactionService.updateTransactionCompletion(newQueueId, "success", Date.now())

          // Remove from local storage
          EmailStorage.removeEmailFromRegistry(kernelAccount.getAddress().toString())

          setSuccess(true)
          return true
        } catch (err) {
          // Update status to failed
          queueService.updateStatus(
            newQueueId,
            "failed",
            100,
            err instanceof Error ? err.message : "Unknown error",
          )
          throw err
        }
      } catch (err) {
        console.error("Failed to remove email:", err)
        setError("Failed to remove email. Please try again.")
        return false
      } finally {
        setIsProcessing(false)
      }
    },
    [emailRegistryService, kernelAccount, pxe],
  )

  // Helper function to get registered email for an address
  const getEmailForAddress = useCallback((address: string): string | null => {
    try {
      return EmailStorage.getRegisteredEmail(address)
    } catch (error) {
      console.error("Error getting email for address:", error)
      return null
    }
  }, [])

  // Auto-lookup function that checks backend first, then blockchain if needed
  const autoLookupEmailAddress = useCallback(
    async (email: string): Promise<EmailLookupResult> => {
      if (!emailRegistryService || !pxe || !kernelAccount) {
        return {
          success: false,
          message: "Email registry service not available",
          isChecking: false,
        }
      }

      if (!EMAIL_REGEX.test(email)) {
        return {
          success: false,
          message: "Invalid email format",
          isChecking: false,
        }
      }

      try {
        // First check if the email hash exists in the backend database
        const emailExists = await emailRegistryService.checkEmailHash(email)

        if (!emailExists) {
          return {
            success: false,
            message: "Email not found in registry",
            isChecking: false,
          }
        }

        // Only query the blockchain if the email exists in our backend
        const associatedAddress = await emailRegistryService.getRegisteredAddress(
          email,
          kernelAccount,
        )

        if (associatedAddress) {
          // Register the address with PXE
          const aztecAddress = AztecAddress.fromString(associatedAddress)
          await pxe.registerSender(aztecAddress)

          return {
            success: true,
            message: `Address found for ${email}: ${associatedAddress.substring(
              0,
              6,
            )}...${associatedAddress.substring(associatedAddress.length - 4)}`,
            address: associatedAddress,
            isChecking: false,
          }
        } else {
          return {
            success: false,
            message: "No registered address found for this email",
            isChecking: false,
          }
        }
      } catch (err) {
        console.error("Failed to lookup email:", err)

        let errorMessage = "Failed to lookup email address"
        if (err instanceof Error) {
          errorMessage = err.message
        }

        return {
          success: false,
          message: errorMessage,
          isChecking: false,
        }
      }
    },
    [emailRegistryService, pxe, kernelAccount],
  )

  // Comprehensive email lookup function with PXE registration (kept for backward compatibility)
  const lookupEmailAddress = useCallback(
    async (email: string): Promise<EmailLookupResult> => {
      if (!emailRegistryService || !pxe || !kernelAccount) {
        return {
          success: false,
          message: "Email registry service not available",
          isChecking: false,
        }
      }

      try {
        // First check if the email hash exists in the backend database
        const emailExists = await emailRegistryService.checkEmailHash(email)

        if (!emailExists) {
          return {
            success: false,
            message: "Email not found in registry",
            isChecking: false,
          }
        }

        // Only query the blockchain if the email exists in our backend
        const associatedAddress = await emailRegistryService.getRegisteredAddress(
          email,
          kernelAccount,
        )

        if (associatedAddress) {
          // Register the address with PXE
          const aztecAddress = AztecAddress.fromString(associatedAddress)
          await pxe.registerSender(aztecAddress)

          return {
            success: true,
            message: `Address found for ${email}: ${associatedAddress.substring(
              0,
              6,
            )}...${associatedAddress.substring(associatedAddress.length - 4)}`,
            address: associatedAddress,
            isChecking: false,
          }
        } else {
          return {
            success: false,
            message: "No registered address found for this email",
            isChecking: false,
          }
        }
      } catch (err) {
        console.error("Failed to lookup email:", err)

        let errorMessage = "Failed to lookup email address"
        if (err instanceof Error) {
          errorMessage = err.message
        }

        return {
          success: false,
          message: errorMessage,
          isChecking: false,
        }
      }
    },
    [emailRegistryService, pxe, kernelAccount],
  )

  const resetState = useCallback(() => {
    setError(null)
    setSuccess(false)
    setQueueId(null)
  }, [])

  return {
    emailRegistryService,
    setEmailRegistryService,
    nonce,
    isProcessing,
    error,
    queueId,
    success,
    handleAddEmailSuccess,
    handleUnlinkEmailSuccess,
    handleRemoveEmailSuccess,
    getEmailForAddress,
    lookupEmailAddress,
    autoLookupEmailAddress,
    resetState,
    processGoogleCredential,
  }
}

// Custom hook for auto email lookup with debouncing
export const useAutoEmailLookup = (email: string, debounceMs: number = 750) => {
  const [isLooking, setIsLooking] = useState(false)
  const [lookupResult, setLookupResult] = useState<EmailLookupResult | null>(null)
  const { autoLookupEmailAddress } = useEmail()

  // Reset result when email changes
  useEffect(() => {
    if (!EMAIL_REGEX.test(email)) {
      setLookupResult(null)
      return
    }

    setLookupResult(null)
  }, [email])

  // Debounced lookup effect
  useEffect(() => {
    if (!EMAIL_REGEX.test(email) || !autoLookupEmailAddress) {
      return
    }

    const timeoutId = setTimeout(async () => {
      setIsLooking(true)
      try {
        const result = await autoLookupEmailAddress(email)
        setLookupResult(result)
      } catch (error) {
        console.error("Auto lookup failed:", error)
        setLookupResult({
          success: false,
          message: "Failed to lookup email",
          isChecking: false,
        })
      } finally {
        setIsLooking(false)
      }
    }, debounceMs)

    return () => clearTimeout(timeoutId)
  }, [email, debounceMs, autoLookupEmailAddress])

  return {
    isLooking,
    lookupResult,
    setLookupResult,
  }
}
