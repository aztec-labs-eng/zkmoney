import { useState, useEffect, useRef } from "react"
import { Loader2, PartyPopper, User, Key, ArrowLeft, Info } from "lucide-react"
import { GoogleLogin, useGoogleLogin } from "@react-oauth/google"
import { useAccountContext, useAssetContext, useNetworkContext } from "src/contexts"
import { shortenAddress } from "src/utils"
import { obsidionLogoDark3 } from "src/assets"
import { PublicKeyRegistry, prepareJwtFromGoogle, decodeJwt } from "@obsidion/kernel"
import { useEmail } from "src/hooks"
import { CopyIconButton } from ".."
import { AddressStorage, EmailStorage } from "src/backend"
import { EmailParams, HashParams } from "src/types/account"
import axios from "axios"

// TODO: add option "use existing passkey" in account create flow...?
// then ppl can use their yubikey or face id or something for a new obsidion account.

export function AccountCreate({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { accountExists, createAccount, createSecretKey } = useAccountContext()
  const { loadAssets } = useAssetContext()
  const { pxe } = useNetworkContext()
  const { emailRegistryService } = useEmail()

  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [status, setStatus] = useState<string>("")
  const [accountCreated, setAccountCreated] = useState(false)
  const [accountAddress, setAccountAddress] = useState<string | null>(null)
  const [isImportAccount, setIsImportAccount] = useState(false)
  const [devMode, setDevMode] = useState(false)

  const emailParamsRef = useRef<EmailParams | undefined>(undefined)
  const hashParamsRef = useRef<HashParams | undefined>(undefined)
  const [isGoogleReady, setIsGoogleReady] = useState(false)

  // Auto-close when account is created
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (accountCreated) {
      timer = setTimeout(() => {
        handleClose()
      }, 10000)
    }
    setIsGoogleReady(true)
    return () => clearTimeout(timer)
  }, [accountCreated])

  // Auto-close when account exists (created in another window)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (accountExists && !accountCreated) {
      timer = setTimeout(() => {
        handleClose()
      }, 1000)
    }
    return () => clearTimeout(timer)
  }, [accountExists, accountCreated])

  // Check URL for Google OAuth redirect code
  useEffect(() => {
    if (opened) {
      const urlParams = new URLSearchParams(window.location.search)
      const code = urlParams.get('code')
      
      if (code) {
        // Clear the URL without refreshing the page
        window.history.replaceState({}, document.title, window.location.pathname)
        
        // Process the code
        processGoogleAuthCode(code)
      }
    }
  }, [opened])

  const processGoogleAuthCode = async (code: string) => {
    if (!pxe || !emailRegistryService) {
      setError("Email registry not initialized")
      return
    }

    setIsLoading(true)
    setError(null)
    
    try {
      // Exchange the code for tokens through our backend
      const response = await axios.post(`${import.meta.env.VITE_BACKEND_URL}/api/auth/google/token`, { code, redirect_uri: window.location.origin + window.location.pathname })
      const { tokens } = response.data
      console.log("tokens", tokens.id_token)

      if (!tokens || !tokens.id_token) {
        throw new Error("Failed to get valid tokens from Google")
      }

      //decode the id_token
      const decoded = decodeJwt(tokens.id_token)
      console.log("decoded", decoded)
      
      // Process the JWT token
      const publicKeyRegistry = new PublicKeyRegistry()
      const { input, subHash, emailHash } = await prepareJwtFromGoogle(
        tokens.id_token,
        publicKeyRegistry,
      )

      // Get the email registry address from storage
      const registryAddress = await AddressStorage.getEmailRegistryAddress()
      if (!registryAddress) {
        throw new Error("Email registry address not found")
      }

      const emailParamsValue = {
        emailRegistryAddr: registryAddress,
        processedJwt: input,
      }

      const hashParamsValue = {
        preEmailHash: emailHash,
        subHash: subHash,
      }

      // Update both refs
      emailParamsRef.current = emailParamsValue
      hashParamsRef.current = hashParamsValue
    } catch (err) {
      console.error("Failed to process Google login:", err)
      setError("Failed to process Google login. Please try again.")
    } finally {
      setIsLoading(false)
    }
  }

  const handleCreateAccount = async () => {
    if (isLoading) return

    setError(null)
    setIsLoading(true)
    // Use ref values instead of state values for the logs and the rest of the function
    const currentEmailParams = emailParamsRef.current
    const currentHashParams = hashParamsRef.current

    if (isImportAccount) {
      if (devMode) {
        setError("Importing dev accounts is not supported yet")
        setIsLoading(false)
        return
      }
      if (currentEmailParams) {
        setError("Importing accounts with email is not supported yet")
        setIsLoading(false)
        return
      }
    }

    try {
      // 1. Create passkey
      setStatus(`Creating ${devMode ? "signer" : "passkey"}...`)

      await createSecretKey(devMode ? 5 : 1, isImportAccount)

      // 2. Create account
      setStatus(`Creating ${isImportAccount ? "imported" : "new"} account...`)
      const address = await createAccount(
        isImportAccount,
        currentEmailParams, // Use ref value
      )

      if (!address) {
        throw new Error("Failed to create account")
      }

      // 3. Register email if provided
      if (currentEmailParams && emailRegistryService) {
        setStatus("Registering email...")
        const decoder = new TextDecoder()
        const nullIndex = currentEmailParams.processedJwt.email_bytes.indexOf(0)
        const cleanBytes =
          nullIndex === -1
            ? currentEmailParams.processedJwt.email_bytes
            : currentEmailParams.processedJwt.email_bytes.slice(0, nullIndex)
        const email = decoder.decode(cleanBytes)
        console.log("Saving email to cache for address:", address.toString(), "email:", email)
        EmailStorage.saveEmailToCache(address.toString(), email)

        // Add the sub to the backend
        if (currentHashParams) {
          console.log("adding subhash to backend")
          try {
            await emailRegistryService.sendSubHashToBackend(
              currentHashParams.preEmailHash,
              currentHashParams.subHash,
            )
            console.log("Successfully sent subhash to backend")
          } catch (err) {
            console.error("Error sending subhash to backend:", err)
          }
        }
      }

      // 4. Load assets to update the state
      setStatus("Finalizing...")
      loadAssets()

      // 5. Mark as successful
      setAccountAddress(address)

      // Mark account as created and clear status
      setAccountCreated(true)
      setStatus("")
    } catch (err) {
      console.error("Failed to create account: ", err)
      setError(`Failed to create account: ${err instanceof Error ? err.message : "Unknown error"}`)
      emailParamsRef.current = undefined
      hashParamsRef.current = undefined
    } finally {
      setDevMode(false)
      setIsLoading(false)
    }
  }

  // Use redirect flow instead of popup
  const googleLogin = useGoogleLogin({
    flow: "auth-code",
    ux_mode: "redirect",
    redirect_uri: window.location.origin + window.location.pathname, // Redirect back to the current page
    onNonOAuthError: (error) => {
      console.error("Google login non-OAuth error:", error)
      setError("Google login failed. Please try again.")
    }
  })

  const handleGoogleError = () => {
    setError("Google login failed. Please try again.")
  }

  const handleClose = () => {
    // Reset all state and refs in the correct order
    setError(null)
    setAccountCreated(false)
    setAccountAddress(null)
    emailParamsRef.current = undefined
    hashParamsRef.current = undefined
    setStatus("")
    onClose()
  }

  if (!opened) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-fadeIn">
      <div className="w-full max-w-[600px] rounded-xl bg-white p-6 shadow-2xl dark:bg-gray-800 animate-scaleIn max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center">
            <img src={obsidionLogoDark3} alt="Obsidion Logo" className="h-10 w-auto mr-4" />
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white">
              {accountCreated
                ? isImportAccount
                  ? "Account Imported!"
                  : "Account Created!"
                : isImportAccount
                ? "Import Account"
                : "Create Account"}
            </h2>
          </div>
          <button
            onClick={handleClose}
            className="rounded-full p-2 text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-200"
          >
            &times;
          </button>
        </div>

        {/* Success Message */}
        {accountCreated ? (
          <div className="flex flex-col items-center text-center p-6">
            <PartyPopper className="h-16 w-16 text-green-500 mb-4" />
            <h3 className="text-xl font-bold text-gray-900 dark:text-white mb-2">
              {isImportAccount ? "Account Imported!" : "Account Created!"}
            </h3>
            <p className="text-gray-600 dark:text-gray-300 mb-6">
              {emailParamsRef.current
                ? "Your account has been created and your email has been registered successfully. Others can now send assets to you using your email address!"
                : "Your account has been created successfully. You can now start using Obsidion Wallet!"}
            </p>
            {accountAddress && (
              <div className="p-4 bg-gray-100 dark:bg-gray-700 rounded-lg w-full mb-6">
                <p className="text-sm text-gray-500 dark:text-gray-400 mb-2">Account Address</p>
                <div className="flex items-center justify-center">
                  <span className="font-mono text-gray-800 dark:text-gray-200">
                    {shortenAddress(accountAddress)}
                  </span>
                  <CopyIconButton text={accountAddress} size={14} />
                </div>
              </div>
            )}
            <p className="text-gray-500 dark:text-gray-400 text-sm">
              This window will close automatically in a few seconds.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Account Type Selection */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div
                className={`p-4 border-2 rounded-lg cursor-pointer transition-all ${
                  !isImportAccount
                    ? "border-purple-500 bg-purple-50 dark:border-blue-500 dark:bg-blue-900/20"
                    : "border-gray-200 dark:border-gray-700 hover:border-purple-300 dark:hover:border-blue-700"
                }`}
                onClick={() => setIsImportAccount(false)}
              >
                <div className="flex items-center">
                  <div className="w-6 h-6 mr-3 flex items-center justify-center">
                    <User className="w-5 h-5 text-purple-600 dark:text-blue-400" />
                  </div>
                  <div>
                    <h4 className="font-medium text-gray-900 dark:text-white">
                      Create New Account
                    </h4>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      Set up a fresh Aztec account with Obsidion. Accounts are secured with
                      Passkeys.
                    </p>
                  </div>
                </div>
              </div>

              <div
                className={`p-4 border-2 rounded-lg cursor-pointer transition-all ${
                  isImportAccount
                    ? "border-purple-500 bg-purple-50 dark:border-blue-500 dark:bg-blue-900/20"
                    : "border-gray-200 dark:border-gray-700 hover:border-purple-300 dark:hover:border-blue-700"
                }`}
                onClick={() => setIsImportAccount(true)}
              >
                <div className="flex items-center">
                  <div className="w-6 h-6 mr-3 flex items-center justify-center">
                    <ArrowLeft className="w-5 h-5 text-purple-600 dark:text-blue-400" />
                  </div>
                  <div>
                    <h4 className="font-medium text-gray-900 dark:text-white">
                      Import Existing Account
                    </h4>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      Recover your existing Obsidion account
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Email Authentication - Always visible */}
            <div className="mt-6">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-md font-semibold text-gray-900 dark:text-white">
                  Sign in with Google
                </h3>
                <div className="text-xs bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-300 px-2 py-1 rounded">
                  Optional
                </div>
              </div>

              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                Connect your email address to receive payments securely and directly via email.
              </p>

              {emailParamsRef.current ? (
                <div className="p-3 bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-300 rounded-lg mb-4 flex items-center">
                  <svg
                    className="w-5 h-5 mr-2"
                    fill="none"
                    strokeWidth="2"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                  <span>Email authenticated successfully!</span>
                </div>
              ) : (
                <div className="w-full mb-4">
                  {isGoogleReady ? (
                    <div className="flex justify-center">
                      <button
                        onClick={() => googleLogin()}
                        className="flex items-center justify-center gap-2 px-4 py-2 bg-white text-gray-800 rounded-full border border-gray-300 hover:bg-gray-50 font-medium transition-colors"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18">
                          <path
                            fill="#4285F4"
                            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                          />
                          <path
                            fill="#34A853"
                            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                          />
                          <path
                            fill="#EA4335"
                            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                          />
                        </svg>
                        Sign in with Google
                      </button>
                    </div>
                  ) : (
                    <div className="w-full flex justify-center py-3 bg-gray-100 dark:bg-gray-700 rounded-lg">
                      <Loader2 className="w-6 h-6 animate-spin text-purple-600 dark:text-blue-400" />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Options */}
            <div className="space-y-3 mt-4">
              <div className="flex items-center space-x-2">
                <input
                  type="checkbox"
                  id="devMode"
                  checked={devMode}
                  onChange={() => !isLoading && setDevMode(!devMode)}
                  disabled={isLoading}
                  className="rounded border-gray-300 text-purple-600 focus:ring-purple-500 dark:border-gray-600 dark:bg-gray-700"
                />
                <label htmlFor="devMode" className="text-sm text-gray-600 dark:text-gray-400">
                  Developer mode (no passkey signature validation)
                </label>
                <div className="relative group inline-block">
                  <Info className="w-4 h-4 text-gray-400 cursor-help hover:text-gray-600 dark:hover:text-gray-300" />
                  <div className="absolute invisible group-hover:visible bottom-full left-1/2 transform -translate-x-1/2 mb-2 w-64 p-2 bg-gray-800 text-white text-xs rounded shadow-lg transition-opacity z-10">
                    Devmode deploys passkey-less account with no tx signature validation. Suitable
                    not only for device with no passkey support but also for testing and development
                  </div>
                </div>
              </div>
            </div>

            {/* Create Account Button */}
            <button
              onClick={handleCreateAccount}
              disabled={isLoading}
              className="w-full px-4 py-3 bg-purple-600 text-white rounded-lg hover:bg-purple-700 dark:bg-blue-600 dark:hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center mt-6"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                  {status || "Creating account..."}
                </>
              ) : (
                <>
                  <Key className="w-5 h-5 mr-2" />
                  {isImportAccount
                    ? "Import Account"
                    : devMode
                    ? "Create Dev Account"
                    : "Create Account with Passkey"}
                </>
              )}
            </button>

            {/* Error Display */}
            {error && (
              <div className="mt-4 p-3 bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-300 rounded-lg">
                {error}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
