import { useState, useEffect, useRef } from "react"
import { Loader2, PartyPopper, Mail, Info } from "lucide-react"
import { GoogleLogin } from "@react-oauth/google"
import { jwtDecode } from "jwt-decode"
import { useAccountContext, useAssetContext } from "src/contexts"
import { shortenAddressSm } from "src/utils"
import { obsidionLogoDark3 } from "src/assets"
import { usePXEContext } from "src/contexts"  
import { getEmailRegistry, prepareJwtFromGoogle, registerEmail } from "src/utils/zklogin/emailRegistry"
import { EmailRegistryContract } from "@obsidion/kernel"
import { PublicKeyRegistry } from "src/utils/zklogin/PublicKeyRegistry.js"
import { Fr } from "@aztec/bb.js"
import { sendSubHashToBackend } from "src/utils/zklogin/utils"


// TODO: add option "use existing passkey" in account create flow...?
// then ppl can use their yubikey or face id or something for a new obsidion account.


export function AccountCreate({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { accountExists, createAccount, createSecretKey, kernelAccount } = useAccountContext()
  const { loadAssets } = useAssetContext()
  const { pxe } = usePXEContext()
  const [emailRegistry, setEmailRegistry] = useState<EmailRegistryContract | undefined>()

  const [step, setStep] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [accountCreated, setAccountCreated] = useState(false)
  const [accountAddress, setAccountAddress] = useState<string | null>(null)
  const [IsImportAccount, setIsImportAccount] = useState(false)
  const [wantsToAddEmail, setWantsToAddEmail] = useState(false)
  const [showEmailFlow, setShowEmailFlow] = useState(false)

  const buttonRef = useRef<HTMLButtonElement>(null)

  const [nonce, setNonce] = useState<string | undefined>()
  const [isNonceLoading, setIsNonceLoading] = useState(true)

  useEffect(() => {
    console.log("Fetching nonce...")
    setIsNonceLoading(true)
    getNonce().then(nonce => {
      console.log("Nonce received:", nonce)
      setNonce(nonce)
      setIsNonceLoading(false)
    }).catch(err => {
      console.error("Error fetching nonce:", err)
      setIsNonceLoading(false)
      setError("Failed to get nonce for authentication")
    })
  }, [])

  useEffect(() => {
    // Remove focus from the button when step changes
    if (buttonRef.current) {
      buttonRef.current.blur()
    }
  }, [step])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (accountCreated) {
      timer = setTimeout(() => {
        handleClose()
      }, 10000)
    }
    return () => clearTimeout(timer)
  }, [accountCreated])


  const handleNext = async () => {
    if (isLoading) return
    console.log("handleNext...")
    setError(null)

    if (step === 1) {
      try {
        setIsLoading(true)
        await createSecretKey(IsImportAccount)
        setStep(2)
      } catch (err) {
        setError(IsImportAccount ? "Failed to recover Passkey" : "Failed to create new Passkey")
      } finally {
        setIsLoading(false)
      }
    } else if (step === 2) {
      try {
        setIsLoading(true)
        const accountAddress = await createAccount(IsImportAccount)
        await loadAssets()
        
        if (!accountAddress) return
        setAccountAddress(accountAddress)
        setStep(3) // Always go to email step
      } catch (err) {
        setError("Failed to create account. Please try again.")
      } finally {
        setIsLoading(false)
      }
    } else if (step === 3) {
      try {
        setIsLoading(true)
        if (wantsToAddEmail) {
          await initializeEmailRegistry()
        } else {
          setAccountCreated(true)
        }
      } catch (err) {
        setError("Failed to process request")
      } finally {
        setIsLoading(false)
      }
    }
  }


  //Nonce for the jwt will be the blocknumber that is checked.
  const getNonce = async () => {
    console.log("Getting block number from PXE...")
    if (!pxe) {
      console.warn("PXE not initialized")
      return undefined
    }
    const blockNumber = await pxe.getBlockNumber()
    
    // Convert to numeric string and pad with zeros if needed
    return blockNumber.toString()
  }


  const handleGoogleSuccess = async (credentialResponse: any) => {
    if (!emailRegistry || !pxe || !kernelAccount) {
      setError("Email registry not initialized")
      return
    }

    setIsLoading(true)
    setError(null)
    try {
      console.log("credentialResponse", credentialResponse)
      // const decodedCredential = jwtDecode(credentialResponse.credential)
      // console.log("decodedCredential", decodedCredential)
      const publicKeyRegistry = new PublicKeyRegistry()
      const { input, subHash, emailHash } = await prepareJwtFromGoogle(credentialResponse.credential, publicKeyRegistry)
      console.log("input", input)
      const result = await registerEmail(emailRegistry, kernelAccount, input)

      //send the subHash to the backend to store
      await sendSubHashToBackend(emailHash, subHash)
      if (!result) {
        throw new Error("Email registration failed")
      }
      
      setShowEmailFlow(false)
      setAccountCreated(true)
    } catch (err) {
      console.error("Failed to add email:", err)
      setError("Failed to add email. Please try again.")
    } finally {
      setIsLoading(false)
    }
  }

  const initializeEmailRegistry = async () => {
    if (!pxe || !kernelAccount) return
    
    try {
      setIsLoading(true)
      const registry = await getEmailRegistry(kernelAccount)
      console.log("registry", registry)
      setEmailRegistry(registry)
      setShowEmailFlow(true)
    } catch (err) {
      console.error("Failed to initialize email registry:", err)
      setError("Failed to initialize email registry. Please try again.")
    } finally {
      setIsLoading(false)
    }
  }


  // Simplified close handler
  const handleClose = () => {
    setStep(1)
    setError(null)
    setAccountCreated(false)
    setAccountAddress(null)
    setShowEmailFlow(false)
    onClose()
  }

  // Simplified handlers for UI interaction
  const handleSwitchCreateImport = () => {
    setIsImportAccount(!IsImportAccount)
    setError(null)
  }

  const handleBack = () => {
    setError(null)
    setStep(step - 1)
  }

  const handleGoogleError = () => {
    setError("Google login failed. Please try again.")
  }

  const renderStepContent = () => {
    if (accountCreated) {
      return (
        <div className="flex flex-col items-center space-y-4 text-center">
          <PartyPopper className="h-12 w-12 text-purple-500 dark:text-blue-500" />
          <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
            {IsImportAccount ? "Wallet Import Successful" : "Wallet Creation Successful"}
          </h3>
          <p className="text-gray-600 dark:text-gray-400">
            {IsImportAccount
              ? "You've successfully imported your account!"
              : "You've successfully created your account!"}
          </p>
          <p className="text-gray-600 dark:text-gray-400">
            {accountAddress ? "Aztec Address: " + shortenAddressSm(accountAddress) : ""}
          </p>
          <button
            onClick={handleClose}
            className="mt-8 px-4 py-2 text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900 transition-colors"
          >
            Got it
          </button>
        </div>
      )
    }

    if (showEmailFlow) {
      getNonce().then(nonce => {
        setNonce(nonce)
      })
      return (
        <div className="flex flex-col items-center space-y-4 text-center">
          <Mail className="h-12 w-12 text-purple-500 dark:text-blue-500" />
          <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
            Add Email to Registry
          </h3>
          <p className="text-gray-600 dark:text-gray-400">
            Add your email to your Aztec account using Google login.
            This will allow others to find and send assets to you using your email address.
          </p>
          {error && (
            <div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
              {error}
            </div>
          )}
          <div className="mt-6">
            {isLoading || isNonceLoading ? (
              <div className="flex items-center justify-center">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {isNonceLoading ? "Preparing Authentication..." : "Adding Email..."}
              </div>
            ) : nonce ? (
              <GoogleLogin
                onSuccess={handleGoogleSuccess}
                onError={handleGoogleError}
                useOneTap
                nonce={nonce}
              />
            ) : (
              <div className="text-red-600 dark:text-red-400">
                Unable to initialize Google login. Please try again.
              </div>
            )}
          </div>
        </div>
      )
    }

    switch (step) {
      case 1:
        return (
          <div>
            {IsImportAccount ? (
              <p className="p-4 mb-4 text-sm text-center dark:text-white">
                Recover your passkey credentials to import an Obsidion account. <br />
                Note that, currently, you can't import Aztec accounts created by other
                wallets.
              </p>
            ) : (
              <div className="flex flex-col space-y-4 items-center justify-center mb-4 p-4">
                {!accountExists && (
                  <>
                    <img src={obsidionLogoDark3} alt="Obsidion Logo" className="w-10 h-10" />
                    <p className="text-sm text-center dark:text-white">
                      <strong className="text-lg block mb-1 text-gray-800 dark:text-gray-200">
                        Welcome to Obsidion Wallet!
                      </strong>
                    </p>
                  </>
                )}
                <p className="text-sm text-center dark:text-white">
                  Create a passkey credential and deploy a new Aztec account. <br />
                  {/* TODO: should take user to a better doc page */}
                  <a
                    href="https://docs.aztec.network/aztec/concepts/accounts/keys"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline text-purple-600 hover:text-purple-700 dark:text-blue-400 dark:hover:text-blue-300 transition-colors"
                  >
                    Learn more about keys in Aztec.
                  </a>
                </p>
              </div>
            )}
          </div>
        )
      case 2:
        return (
          <div className="space-y-4">
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              Confirm Account {IsImportAccount ? "Import" : "Creation"}
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              {IsImportAccount
                ? "Your passkey credential is recovered. Complete the import process?"
                : "Your passkey credential is created. Proceed to create an account?"}
            </p>
          </div>
        )
      case 3:
        return (
          <div className="space-y-4">
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              Add Email to Registry
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              Would you like to add your email to the registry? This will allow others to find and send assets to you using your email address.
              Your actual email address will not be stored.
              This is not required and can be done later and changed in the settings menu.
            </p>
            <div className="flex items-center space-x-2 mt-4">
              <div className="flex items-center space-x-2">
                <input
                  type="checkbox"
                  id="addEmail"
                  checked={wantsToAddEmail}
                  onChange={(e) => setWantsToAddEmail(e.target.checked)}
                  className="rounded border-gray-300 text-purple-600 focus:ring-purple-500 dark:border-gray-600 dark:bg-gray-700"
                />
                <label htmlFor="addEmail" className="text-sm text-gray-600 dark:text-gray-400 text-center">
                  Yes, I want to add my email
                </label>
                <div className="relative group">
                  <Info className="h-4 w-4 text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-400 cursor-help" />
                  <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 p-2 bg-gray-900 dark:bg-gray-700 text-white text-xs rounded-lg opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 shadow-lg">
                    <div className="text-left space-y-1">
                      <p>By adding your email:</p>
                      <ul className="list-disc pl-4">
                        <li>You'll need to verify via Google Sign-in</li>
                      </ul>
                    </div>
                    <div className="absolute bottom-0 left-1/2 -translate-x-1/2 translate-y-full w-2 h-2 border-8 border-transparent border-t-gray-900 dark:border-t-gray-700"></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )
      default:
        return null
    }
  }

  // Update the button text based on step
  const getButtonText = () => {
    if (isLoading) {
      return step === 1
        ? IsImportAccount
          ? "Recovering Passkey..."
          : "Creating Passkey..."
        : step === 2
        ? IsImportAccount
          ? "Importing Account..."
          : "Creating Account..."
        : "Processing..."
    }
    return step === 3 ? "Continue" : step === 2 ? "Confirm" : "Next"
  }

  if (!opened) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[600px] rounded-lg bg-white dark:bg-gray-900 p-6 text-gray-900 dark:text-white shadow-xl">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-200">
            {IsImportAccount
              ? accountCreated
                ? "Account Imported"
                : "Import Account"
              : accountCreated
              ? "Account Created"
              : "Create Account"}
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

        <div className="space-y-6">
          {renderStepContent()}
          {error && (
            <div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
              {error}
            </div>
          )}
        </div>

        <div className="flex flex-col items-center justify-center mt-6">
          <button
            ref={buttonRef}
            onClick={handleNext}
            disabled={isLoading}
            className={`
								w-full px-4 py-2 rounded-md font-medium transition-all duration-200 ease-in-out
								focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900
								${
                isLoading
                  ? "bg-purple-100 dark:bg-blue-600/30 text-purple-400 dark:text-blue-300 cursor-not-allowed"
                  : "text-purple-600 bg-purple-50 hover:bg-purple-100 dark:text-white dark:bg-blue-600 dark:hover:bg-blue-700"
              }
							`}
          >
            {isLoading ? (
              <div className="flex items-center justify-center">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {getButtonText()}
              </div>
            ) : (
              getButtonText()
            )}
          </button>
          {step === 1 && (
            <>
              {IsImportAccount ? (
                <p
                  // onClick={handleSwitchCreateImport}
                  onClick={() => {
                    setIsImportAccount(false)
                    setStep(1)
                  }}
                  className="underline text-sm text-purple-600 dark:text-blue-400 mt-4 cursor-pointer hover:text-purple-800 dark:hover:text-blue-300"
                >
                  Create new account?
                </p>
              ) : (
                <p
                  onClick={handleSwitchCreateImport}
                  className="underline text-sm text-purple-600 dark:text-blue-400 mt-4 cursor-pointer hover:text-purple-800 dark:hover:text-blue-300"
                >
                  Already have an account?{" "}
                </p>
              )}
            </>
          )}
          {step !== 1 && !isLoading && (
            <p
              onClick={handleBack}
              className="underline text-sm text-purple-600 dark:text-blue-400 mt-4 cursor-pointer hover:text-purple-800 dark:hover:text-blue-300"
            >
              Back
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
