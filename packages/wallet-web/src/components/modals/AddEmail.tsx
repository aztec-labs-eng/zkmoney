//this will be similar to the account create modal. For adding email to the registry.

import { useState, useEffect } from "react"
import { Loader2, Mail } from "lucide-react"
import { GoogleLogin } from "@react-oauth/google"
import { useAccountContext } from "src/contexts"
import { jwtDecode } from "jwt-decode"
import { getEmailRegistry, registerEmail } from "src/utils/emailRegistry"
import { EmailRegistryContract } from "src/backend/contracts/EmailRegistry"
import { usePXEContext } from "src/contexts"
import { GasSettings } from "@aztec/circuits.js"
import { NoFeePaymentMethod } from "@aztec/aztec.js"

//need to deploy the registry contract for the demo
//in the real version, this will be able to be hardcoded.


export function AddEmail({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [emailAdded, setEmailAdded] = useState(false)
  const { accountExists, kernelAccount } = useAccountContext()
  const [emailRegistry, setEmailRegistry] = useState<EmailRegistryContract | undefined>()
  const { pxe } = usePXEContext()

  // Initialize email registry when modal opens
  useEffect(() => {
    const initializeEmailRegistry = async () => {
      if (!opened || !pxe) return
      
      try {
        setIsLoading(true)
        const registry = await getEmailRegistry(pxe)
        setEmailRegistry(registry)
      } catch (err) {
        console.error("Failed to initialize email registry:", err)
        setError("Failed to initialize email registry. Please try again.")
      } finally {
        setIsLoading(false)
      }
    }

    initializeEmailRegistry()
  }, [opened, pxe])

  useEffect(() => {
    let timer: NodeJS.Timeout
    if (emailAdded) {
      timer = setTimeout(() => {
        handleClose()
      }, 10000)
    }
    return () => clearTimeout(timer)
  }, [emailAdded])

  const handleClose = () => {
    setError(null)
    setEmailAdded(false)
    onClose()
  }

  const handleGoogleSuccess = async (credentialResponse: any) => {
    if (!emailRegistry || !kernelAccount || !pxe) {
        console.log("emailRegistry", emailRegistry)
        console.log("kernelAccount", kernelAccount)
        console.log("pxe", pxe)
      setError("Email registry not initialized")
      return
    }

    setIsLoading(true)
    setError(null)
    try {
      console.log("Google credential:", credentialResponse)
      const decodedCredential = jwtDecode(credentialResponse.credential)
      console.log("Decoded Google credential:", decodedCredential)
      
      // Register email and get transaction request
      const result = await registerEmail(
        emailRegistry,
        kernelAccount,
        decodedCredential
      )
      
      if (!result) {
        throw new Error("Email registration failed")
      }
      
      const { txHash } = result
      console.log("txHash", txHash)
      //do we want to broadcast this to the user?
      console.log("Email registration transaction completed")
      setEmailAdded(true)
    } catch (err) {
      console.error("Failed to add email:", err)
      setError("Failed to add email. Please try again.")
    } finally {
      setIsLoading(false)
    }
  }

  const handleGoogleError = () => {
    setError("Google login failed. Please try again.")
  }

  if (!opened) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[600px] rounded-lg bg-white dark:bg-gray-900 p-6 text-gray-900 dark:text-white shadow-xl">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-200">
            {emailAdded ? "Email Added" : "Add Email"}
          </h2>
          <button
            onClick={handleClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500 rounded-full p-1"
          >
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        {emailAdded ? (
          <div className="flex flex-col items-center space-y-4 text-center">
            <Mail className="h-12 w-12 text-purple-500 dark:text-blue-500" />
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              Email Successfully Added
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              Your email has been successfully added to your account!
            </p>
            <button
              onClick={handleClose}
              className="mt-8 px-4 py-2 text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900 transition-colors"
            >
              Got it
            </button>
          </div>
        ) : (
          <>
            <div className="space-y-6">
              <div className="flex flex-col space-y-4 items-center justify-center mb-4 p-4">
                <p className="text-sm text-center dark:text-white">
                  Add your email to your Aztec account using Google login.
                  <br />
                  This will allow others to find and send assets to you using your email address.
                </p>
              </div>

              {error && (
                <div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
                  {error}
                </div>
              )}
            </div>

            <div className="flex flex-col items-center justify-center mt-6">
              {isLoading ? (
                <div className="flex items-center justify-center w-full px-4 py-2 rounded-md bg-purple-100 dark:bg-blue-600/30 text-purple-400 dark:text-blue-300">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Adding Email...
                </div>
              ) : (
                <GoogleLogin
                  onSuccess={handleGoogleSuccess}
                  onError={handleGoogleError}
                  useOneTap
                />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}