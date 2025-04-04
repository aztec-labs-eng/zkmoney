import { useState, useEffect, useRef } from "react"
import { Loader2, PartyPopper, User, Key, ArrowLeft, Info } from "lucide-react"
import { GoogleLogin } from "@react-oauth/google"
import { useAccountContext, useAssetContext, useNetworkContext } from "src/contexts"
import { shortenAddress } from "src/utils"
import { obsidionLogoDark3 } from "src/assets"
import { PublicKeyRegistry, prepareJwtFromGoogle } from "@obsidion/kernel"
import { useEmail } from "src/hooks"
import { CopyIconButton } from ".."
import { AddressStorage, EmailStorage } from "src/backend"
import { EmailParams, HashParams } from "src/types/account"

// TODO: add option "use existing passkey" in account create flow...?
// then ppl can use their yubikey or face id or something for a new obsidion account.

export function AccountCreate({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { accountExists, createAccount, createSecretKey, importAccount, importSecretKey } = useAccountContext()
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
  const [nonce, setNonce] = useState<string | undefined>()
  const [isGoogleReady, setIsGoogleReady] = useState(false)

  // Fetch nonce when modal is opened
  useEffect(() => {
    if (opened) {
      getNonce()
        .then((nonce) => {
          setNonce(nonce)
          setIsGoogleReady(true)
        })
        .catch((err) => {
          console.error("Error fetching nonce:", err)
          setError("Failed to get nonce for authentication")
        })
    }
  }, [opened])

  // Auto-close when account is created
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (accountCreated) {
      timer = setTimeout(() => {
        handleClose()
      }, 10000)
    }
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

  const handleAccountFunctionCaller = async () => {
    if (isImportAccount) {
      await handleImportAccount()
    } else {
      await handleCreateAccount()
    }
  }

  const handleImportAccount = async () => {
    if (isLoading) return
    setError(null)
    setIsLoading(true)

    if (devMode) {
      setError("Importing dev accounts is not supported yet")
      setIsLoading(false)
      return
    }

    try {
      // 1. Create/recover passkey
      setStatus("Recovering passkey...")
      await importSecretKey(devMode ? 5 : 1)

      // 2. Import account with email params if available
      setStatus("Importing account...")
      const currentHashParams = hashParamsRef.current;
      
      let subHashParam: bigint | undefined = undefined;
      
      // Convert to BigInt if available
      if (currentHashParams?.subHash) {
        // Convert Fr to string and then to BigInt to ensure compatibility
        subHashParam = BigInt(currentHashParams.subHash.toString());
      }
      
      const kernelAccount = await importAccount(subHashParam);

      if (!kernelAccount) {
        throw new Error("Failed to import account")
      }

      // 3. Load assets to update the state
      setStatus("Finalizing...")
      loadAssets()

      // 4. Mark as successful
      setAccountAddress(kernelAccount.getAddress().toString())
      
      // Mark account as imported and clear status
      setAccountCreated(true)
      setStatus("")
    } catch (err) {
      console.error("Failed to import account: ", err)
      setError(`Failed to import account: ${err instanceof Error ? err.message : "Unknown error"}`)
      emailParamsRef.current = undefined
      hashParamsRef.current = undefined
    } finally {
      setDevMode(false)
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

    try {
      // 1. Create passkey
      setStatus(`Creating ${devMode ? "signer" : "passkey"}...`)

      await createSecretKey(devMode ? 5 : 1)

      // 2. Create or import account
      setStatus("Creating new account...")
      
      const kernelAccount = await createAccount(
        currentEmailParams
      )

      if (!kernelAccount) {
        throw new Error("Failed to create account")
      }

      // 3. Register email if provided (for new accounts only, not imports)
      if (currentEmailParams && emailRegistryService) {
        setStatus("Registering email...")
        const decoder = new TextDecoder()
        const nullIndex = currentEmailParams.processedJwt.email_bytes.indexOf(0)
        const cleanBytes =
          nullIndex === -1
            ? currentEmailParams.processedJwt.email_bytes
            : currentEmailParams.processedJwt.email_bytes.slice(0, nullIndex)
        const email = decoder.decode(cleanBytes)
        console.log("Saving email to cache for address:", kernelAccount.getAddress().toString(), "email:", email)
        EmailStorage.saveEmailToCache(kernelAccount.getAddress().toString(), email)

        // Add the sub to the backend
        if (currentHashParams && pxe && emailRegistryService && kernelAccount) {
          console.log("adding subhash to backend")
          try {
            await emailRegistryService.sendSubHashToBackend(
              currentHashParams.preEmailHash,
              BigInt(currentHashParams.subHash.toString()),
            )

            const metadata = await pxe.getContractMetadata(kernelAccount.getAddress())
            const initHash = metadata.contractInstance?.initializationHash
            if(initHash) {
              try {
                await emailRegistryService.sendInitHashToBackend(currentHashParams.subHash, BigInt(initHash.toString()))
              } catch (err) {
                console.error("Error sending inithash to backend:", err)
              }
            }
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
      setAccountAddress(kernelAccount.getAddress().toString())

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

  //Nonce for the jwt will be the blocknumber that is checked.
  const getNonce = async () => {
    if (!pxe) {
      console.warn("PXE not initialized")
      return undefined
    }
    const blockNumber = await pxe.getBlockNumber()
    return blockNumber.toString()
  }

  const handleGoogleSuccess = async (credentialResponse: any) => {
    if (!pxe || !emailRegistryService) {
      setError("Email registry not initialized")
      return
    }

    setIsLoading(true)
    setError(null)
    try {
      // Process the JWT
      const publicKeyRegistry = new PublicKeyRegistry()
      const { input, subHash, emailHash } = await prepareJwtFromGoogle(
        credentialResponse.credential,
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

      // Update both refs and state - important to set these synchronously
      emailParamsRef.current = emailParamsValue
      hashParamsRef.current = hashParamsValue
    } catch (err) {
      console.error("Failed to process Google login:", err)
      setError("Failed to process Google login. Please try again.")
    } finally {
      setIsLoading(false)
    }
  }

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
                {isImportAccount
                  ? "Sign in with Google to recover an account associated with your email address."
                  : "Connect your email address to receive payments securely and directly via email."}
              </p>

              {isImportAccount && (
                <div className="p-4 bg-blue-50 dark:bg-blue-900/20 text-blue-800 dark:text-blue-300 rounded-lg mb-4">
                  <div className="flex items-start">
                    <Info className="w-5 h-5 mr-2 mt-0.5 flex-shrink-0" />
                    <div className="text-sm">
                      <p className="font-medium mb-1">Importing an Account</p>
                      <p className="mb-2">
                        If you originally created your account with email integration, you <strong>must</strong> sign 
                        in with the same Google account to recover it.
                      </p>
                      <p>
                        If you created your account without email, your passkey will be used for recovery instead.
                      </p>
                    </div>
                  </div>
                </div>
              )}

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
                    <div className=" flex justify-center">
                      <GoogleLogin
                        onSuccess={handleGoogleSuccess}
                        onError={handleGoogleError}
                        nonce={nonce}
                        type="standard"
                        shape="pill"
                        theme="filled_black"
                        size="large"
                        width="50%"
                      />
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
              onClick={handleAccountFunctionCaller}
              disabled={isLoading}
              className="w-full px-4 py-3 bg-purple-600 text-white rounded-lg hover:bg-purple-700 dark:bg-blue-600 dark:hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center mt-6"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                  {status || "Processing..."}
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
