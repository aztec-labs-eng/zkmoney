import { useState, useCallback } from "react"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { useEmail } from "./useEmail"
import { CredentialResponse } from "@react-oauth/google"
import { getEmailHashFromJwt, ContractService, TeeIDContract } from "@obsidion/kernel"
import { ACCOUNT_ADDRESS_SALT } from "src/utils"

const RECOVERY_SERVICE_URL = import.meta.env.VITE_RECOVERY_SERVICE_URL || "http://localhost:5001"

interface RecoveryResult {
  success: boolean
  message: string
  masterKey?: string
  salt?: number | string
  recoveryMethod?: string
  error?: string
}

interface AddRecoveryResult {
  success: boolean
  message: string
  teeId?: string
  error?: string
}

export const useRecovery = () => {
  const [isProcessing, setIsProcessing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const { kernelAccount } = useAccountContext()
  const { processGoogleCredential } = useEmail()

  async function getTeeId() {
    try {
      const response = await fetch(`${RECOVERY_SERVICE_URL}/tee-info`)
      const result = await response.json()

      return result.teeId
    } catch (err) {
      console.error("Failed to get TEE ID:", err)
      return null
    }
  }

  // Add recovery method for the current account
  const addRecoveryMethod = useCallback(
    async (credentialResponse: CredentialResponse): Promise<AddRecoveryResult> => {
      if (!kernelAccount) {
        return { success: false, message: "No account logged in", error: "No account" }
      }

      if (!credentialResponse.credential) {
        return { success: false, message: "No credential received", error: "No credential" }
      }

      setIsProcessing(true)
      setError(null)
      setSuccess(null)

      try {
        // Process the Google JWT
        const processedJwt = await processGoogleCredential(credentialResponse.credential)
        if (!processedJwt) {
          throw new Error("Failed to process Google credential")
        }

        // Get the email hash from the JWT
        const recoveryIdentifier = await getEmailHashFromJwt(credentialResponse.credential)

        // Get the TEE ID from the deployed contract
        const teeId = await getTeeId()

        const accountId = kernelAccount.getAddress().toString()
        const masterKey = kernelAccount.getSecretKey().toString()
        const recoveryMethod = "zkJWT"

        const response = await fetch(`${RECOVERY_SERVICE_URL}/add-recovery`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            accountId,
            masterKey,
            recoveryMethod,
            recoveryIdentifier: recoveryIdentifier.toString(),
            jwt: credentialResponse.credential,
            teeId: teeId,
            salt: ACCOUNT_ADDRESS_SALT, // Include the salt used for this account
          }),
        })

        const result = await response.json()

        if (!response.ok) {
          throw new Error(result.error || "Failed to add recovery method")
        }

        setSuccess(result.message)
        return result
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : "Unknown error"
        setError(errorMessage)
        return { success: false, message: errorMessage, error: errorMessage }
      } finally {
        setIsProcessing(false)
      }
    },
    [kernelAccount, processGoogleCredential],
  )

  // Recover account using JWT
  const recoverWithJWT = useCallback(
    async (
      credentialResponse: CredentialResponse,
      expectedNonce?: string,
    ): Promise<RecoveryResult> => {
      if (!credentialResponse.credential) {
        return { success: false, message: "No credential received", error: "No credential" }
      }

      setIsProcessing(true)
      setError(null)
      setSuccess(null)

      try {
        // Process the Google JWT
        const processedJwt = await processGoogleCredential(credentialResponse.credential)
        if (!processedJwt) {
          throw new Error("Failed to process Google credential")
        }

        const response = await fetch(`${RECOVERY_SERVICE_URL}/recover/jwt`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            jwt: credentialResponse.credential,
            expectedNonce,
            processedJwt: {
              input: processedJwt.input,
              subHash: processedJwt.subHash.toString(),
              emailHash: processedJwt.preEmailHash.toString(),
              email: processedJwt.email,
            },
          }),
        })

        const result = await response.json()

        if (!response.ok) {
          throw new Error(result.error || "Failed to recover account")
        }

        setSuccess("Account recovered successfully!")
        return result
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : "Unknown error"
        setError(errorMessage)
        return { success: false, message: errorMessage, error: errorMessage }
      } finally {
        setIsProcessing(false)
      }
    },
    [processGoogleCredential],
  )

  // Get recovery service info (for testing)
  const getRecoveryServiceInfo = useCallback(async () => {
    try {
      const response = await fetch(`${RECOVERY_SERVICE_URL}/tee-info`)
      const result = await response.json()
      return result
    } catch (err) {
      console.error("Failed to get recovery service info:", err)
      return null
    }
  }, [])

  // Clear recovery service data (for testing)
  const clearRecoveryData = useCallback(async () => {
    try {
      const response = await fetch(`${RECOVERY_SERVICE_URL}/test/clear-all`, {
        method: "DELETE",
      })
      const result = await response.json()
      return result
    } catch (err) {
      console.error("Failed to clear recovery data:", err)
      return null
    }
  }, [])

  const resetState = useCallback(() => {
    setError(null)
    setSuccess(null)
  }, [])

  //  //check if the teeId is the same as the one in the contract
  //  const contractService = ContractService.getInstance()
  //  const teeContract = (await contractService.getContract(
  //    "teeContract",
  //    kernelAccount,
  //  )) as TeeIDContract
  //  const teeIdFromContract = await teeContract.methods.readTeeID().simulate()
  //  if (teeIdFromContract.toString() !== result.teeId) {
  //    throw new Error("TEE ID mismatch")
  //  }

  return {
    isProcessing,
    error,
    success,
    addRecoveryMethod,
    recoverWithJWT,
    getRecoveryServiceInfo,
    clearRecoveryData,
    resetState,
  }
}
