import { useState, useEffect, useRef } from "react"
import { Loader2, PartyPopper, Mail, Info, CheckCircle2 } from "lucide-react"
import { GoogleLogin } from "@react-oauth/google"
import { useAccountContext, useAssetContext, useNetworkContext } from "src/contexts"
import { shortenAddressSm, getPaymentOptions } from "src/utils"
import { obsidionLogoDark3 } from "src/assets"
import { PublicKeyRegistry, prepareJwtFromGoogle } from "@obsidion/kernel"
import { useEmail } from "src/hooks"
import { CopyIconButton } from ".."
import { JwtInput } from "@obsidion/kernel"
import { AddressStorage, EmailStorage } from "src/backend"
import { AztecAddress } from "@aztec/aztec.js"

// TODO: add option "use existing passkey" in account create flow...?
// then ppl can use their yubikey or face id or something for a new obsidion account.


export function AccountCreate({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { accountExists, createAccount, createSecretKey, kernelAccount } = useAccountContext()
  const { loadAssets } = useAssetContext()
  const { pxe } = useNetworkContext()
  const { emailRegistryService } = useEmail()

  const [step, setStep] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [accountCreated, setAccountCreated] = useState(false)
  const [accountAddress, setAccountAddress] = useState<string | null>(null)
  const [IsImportAccount, setIsImportAccount] = useState(false)
  const [wantsToAddEmail, setWantsToAddEmail] = useState(false)
  const [showEmailFlow, setShowEmailFlow] = useState(false)
  const [precomputedAddress, setPrecomputedAddress] = useState<string | null>(null)
  const [devMode, setDevMode] = useState(false)
  const [googleCredential, setGoogleCredential] = useState<string | null>(null)
  const [processedJwt, setProcessedJwt] = useState<JwtInput | undefined>(undefined)
  const [emailRegistryAddr, setEmailRegistryAddr] = useState<AztecAddress | undefined>(undefined)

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

  // when popup creates a new accs, this modal in the original page should be closed
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (accountExists && !accountCreated) {
      timer = setTimeout(() => {
        handleClose()
      }, 1000)
    }
    return () => clearTimeout(timer)
  }, [accountExists, accountCreated])

  // Modified flow: First ask if email, then create passkey, then create account
  const handleNext = async () => {
    if (isLoading) return
    console.log("handleNext...")
    setError(null)

    if (step === 1) {
      // First step - Choose between import and create, and if email should be added
      console.log("step 1 - Choose account type and email option")
      
      if (wantsToAddEmail) {
        // If user wants email, go to email login (Google) first
        setShowEmailFlow(true)
      } else {
        // If no email, go directly to passkey creation
        setStep(3)
      }
    } else if (step === 2) {
      // Second step - Email verification complete, move to passkey creation
      setStep(3)
    } else if (step === 3) {
      // Third step - Create or recover passkey (with JWT if available)
      console.log("step 3 - Create passkey")
      try {
        setIsLoading(true)
        
        // Create passkey with email information if available
        const precomputedAddr = await createSecretKey(
          devMode ? 5 : 1, 
          IsImportAccount,
          emailRegistryAddr, // This will be set from the Google login if wantsToAddEmail is true
          processedJwt // This will be set from the Google login if wantsToAddEmail is true
        )
        
        console.log("precomputedAddr in AccountCreate: ", precomputedAddr)
        if (precomputedAddr) {
          setPrecomputedAddress(precomputedAddr)
        }
        
        // Go to final confirmation step
        setStep(4)
      } catch (err) {
        console.error("Failed to create secret key: ", err)
        setError(IsImportAccount ? "Failed to recover Passkey" : "Failed to create new Passkey")
      } finally {
        setIsLoading(false)
      }
    } else if (step === 4) {
      // Fourth step - Create account with all the prepared information
      try {
        setIsLoading(true)
        
        // Create the account with email registry and JWT if applicable
        const accountAddress = await createAccount(
          IsImportAccount,
          emailRegistryAddr,
          processedJwt
        )
        
        if (!accountAddress) {
          throw new Error("Failed to create account")
        }

        if (processedJwt) {
          const decoder = new TextDecoder()
          const nullIndex = processedJwt.email_bytes.indexOf(0)
          const cleanBytes =
            nullIndex === -1 ? processedJwt.email_bytes : processedJwt.email_bytes.slice(0, nullIndex)
          const email = decoder.decode(cleanBytes)
          EmailStorage.saveEmailToCache(accountAddress.toString(), email)
        }
        
        // Load assets to update the state
        await loadAssets()
        
        // Mark as successful
        setAccountAddress(accountAddress)
        setAccountCreated(true)
      } catch (err) {
        console.error("Failed to create account: ", err)
        setError("Failed to create account. Please try again.")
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
    if (!pxe || !emailRegistryService) {
      setError("Email registry not initialized")
      return
    }

    setIsLoading(true)
    setError(null)
    try {
      console.log("credentialResponse", credentialResponse)
      setGoogleCredential(credentialResponse.credential)
      
      // Process the JWT first
      const publicKeyRegistry = new PublicKeyRegistry()
      const { input, subHash, emailHash } = await prepareJwtFromGoogle(
        credentialResponse.credential, 
        publicKeyRegistry
      )
      
      console.log("JWT processing complete")
      console.log("Email hash:", emailHash.toString())
      console.log("Sub hash:", subHash.toString())
      
      // Get the email registry address from storage
      const registryAddress = await AddressStorage.getEmailRegistryAddress()
      if (!registryAddress) {
        throw new Error("Email registry address not found")
      }
      
      // Store the JWT input and email registry address for later use in createSecretKey
      setProcessedJwt(input)
      setEmailRegistryAddr(registryAddress)
      
      console.log("Email registry address from storage:", registryAddress.toString())
      console.log("JWT input details:", {
        available: !!input,
        email_bytes: input ? input.email_bytes : "N/A",
        jwt_iat: input ? input.jwt_iat : "N/A",
        jwk_id: input ? input.jwk_id : "N/A"
      })
      
      // Hide the email flow now that we have the JWT
      setShowEmailFlow(false)
      
      // Move to the passkey creation step
      setStep(3)
    } catch (err) {
      console.error("Failed to process Google login:", err)
      setError("Failed to process Google login. Please try again.")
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
    if (showEmailFlow) {
      setShowEmailFlow(false)
    } else {
      setStep(step - 1)
    }
  }

  const handleGoogleError = () => {
    setError("Google login failed. Please try again.")
  }

  const renderStepContent = () => {
    if (accountCreated) {
      return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-[600px] rounded-lg bg-white dark:bg-gray-900 p-6 text-gray-900 dark:text-white shadow-xl">
            <div className="flex flex-col items-center justify-center space-y-6 py-8">
              <div className="flex h-20 w-20 items-center justify-center rounded-full bg-green-100 dark:bg-green-900">
                <PartyPopper className="h-10 w-10 text-green-600 dark:text-green-400" />
              </div>
              <h3 className="text-2xl font-bold text-gray-800 dark:text-gray-200">
                {IsImportAccount ? "Account Imported!" : "Account Created!"}
              </h3>
              <p className="text-center text-gray-600 dark:text-gray-400 max-w-md">
                {wantsToAddEmail ? 
                  "Your account has been created and your email has been registered successfully. Others can now send assets to you using your email address!" :
                  "Your account has been created successfully. You can now start using Obsidion Wallet!"}
              </p>
              {accountAddress && (
                <div className="mt-2 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg w-full max-w-md">
                  <p className="text-sm text-gray-500 dark:text-gray-400 mb-2">Account Address</p>
                  <div className="flex items-center justify-center">
                    <span className="text-purple-600 dark:text-blue-400 font-mono">
                      {shortenAddressSm(accountAddress)}
                    </span>
                    <CopyIconButton text={accountAddress} size={14} />
                  </div>
                </div>
              )}
              <div className="flex flex-col items-center">
                <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                  This window will close automatically in a few seconds.
                </p>
                <button
                  onClick={handleClose}
                  className="px-8 py-3 rounded-md bg-purple-600 text-white hover:bg-purple-700 dark:bg-blue-600 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900 transition-colors font-medium"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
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
            Sign in with Google
          </h3>
          <p className="text-gray-600 dark:text-gray-400">
            Your email address will be registered with your Aztec account, allowing others to send 
            assets to you using your email instead of your wallet address.
          </p>
          <div className="bg-purple-50 dark:bg-gray-800 p-3 rounded-md text-sm text-left">
            <p className="text-gray-600 dark:text-gray-400 mb-2 font-medium">What happens when you sign in:</p>
            <ul className="list-disc pl-5 text-gray-600 dark:text-gray-400 space-y-1">
              <li>We create a secure hash of your email</li>
              <li>Only the hash is stored on-chain, not your actual email</li>
              <li>We verify your identity via Google's secure system</li>
              <li>You'll proceed to create a passkey after signing in</li>
            </ul>
          </div>
          {error && (
            <div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
              {error}
            </div>
          )}
          <div className="mt-6">
            {isLoading || isNonceLoading ? (
              <div className="flex items-center justify-center">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {isNonceLoading ? 
                  "Preparing Authentication..." : 
                  "Processing Google Sign-in..."}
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
          <div className="space-y-4">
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
                    Create a new Aztec account with Obsidion. This account will be secured with a passkey.
                  </p>
                  <ol className="text-sm text-left dark:text-white list-decimal pl-6 w-full">
                    <li className="mb-2">Create your Aztec account</li>
                    <li className="mb-2">Create a passkey for secure access</li>
                    <li className="mb-2">Optional: Register your email for easy payments</li>
                  </ol>
                  <p className="text-sm text-center dark:text-white">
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
            
            <div className="flex flex-col space-y-4 mt-4">
              <div className="flex items-center space-x-2">
                <input
                  type="checkbox"
                  id="addEmail"
                  checked={wantsToAddEmail}
                  onChange={(e) => setWantsToAddEmail(e.target.checked)}
                  className="rounded border-gray-300 text-purple-600 focus:ring-purple-500 dark:border-gray-600 dark:bg-gray-700"
                />
                <label htmlFor="addEmail" className="text-sm text-gray-600 dark:text-gray-400">
                  Add email to registry
                </label>
                <div className="relative group">
                  <Info className="h-4 w-4 text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-400 cursor-help" />
                  <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 p-2 bg-gray-900 dark:bg-gray-700 text-white text-xs rounded-lg opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 shadow-lg z-10">
                    <div className="text-left space-y-1">
                      <p>By adding your email:</p>
                      <ul className="list-disc pl-4">
                        <li>Others can find and send assets to you using your email</li>
                        <li>Your actual email address will not be stored on-chain</li>
                        <li>You'll need to verify via Google Sign-in</li>
                      </ul>
                    </div>
                    <div className="absolute bottom-0 left-1/2 -translate-x-1/2 translate-y-full w-2 h-2 border-8 border-transparent border-t-gray-900 dark:border-t-gray-700"></div>
                  </div>
                </div>
              </div>
              
              {!IsImportAccount && (
                <div className="flex items-center space-x-2">
                  <input
                    type="checkbox"
                    id="devMode"
                    checked={devMode}
                    onChange={(e) => setDevMode(e.target.checked)}
                    className="rounded border-gray-300 text-purple-600 focus:ring-purple-500 dark:border-gray-600 dark:bg-gray-700"
                  />
                  <label htmlFor="devMode" className="text-sm text-gray-600 dark:text-gray-400">
                    Create developer account
                  </label>
                  <div className="relative group">
                    <Info className="h-4 w-4 text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-400 cursor-help" />
                    <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 p-2 bg-gray-900 dark:bg-gray-700 text-white text-xs rounded-lg opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 shadow-lg z-10">
                      <p className="text-left">
                        Developer accounts use a simpler authentication method suitable for development and testing.
                        Not recommended for production use.
                      </p>
                      <div className="absolute bottom-0 left-1/2 -translate-x-1/2 translate-y-full w-2 h-2 border-8 border-transparent border-t-gray-900 dark:border-t-gray-700"></div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )
      case 2:
        return (
          <div className="space-y-4">
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              Google Sign-in Complete
            </h3>
            <div className="flex items-center justify-center mb-4">
              <CheckCircle2 className="h-12 w-12 text-green-500" />
            </div>
            <p className="text-gray-600 dark:text-gray-400">
              Your email has been verified successfully. Now you'll create a passkey to secure your account.
            </p>
            
            <div className="p-3 bg-gray-50 dark:bg-gray-800 rounded-md">
              <p className="text-sm text-gray-600 dark:text-gray-400">
                In the next step, you'll create a passkey for secure access to your new Aztec account.
                This passkey can be your fingerprint, face ID, or another secure credential.
              </p>
            </div>
          </div>
        )
      case 3:
        return (
          <div className="space-y-4">
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              Create Passkey
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              {wantsToAddEmail 
                ? "You've successfully verified your email. Now create a passkey for secure access to your account."
                : "Create a passkey for secure access to your new Aztec account."}
            </p>
            
            <div className="p-3 bg-purple-50 dark:bg-gray-800 rounded-md text-sm">
              <p className="font-medium mb-2 text-gray-700 dark:text-gray-300">What is a passkey?</p>
              <p className="text-gray-600 dark:text-gray-400 mb-2">
                A passkey is a more secure alternative to passwords, using biometrics like your fingerprint 
                or facial recognition to securely access your account.
              </p>
              <p className="text-gray-600 dark:text-gray-400">
                When you click "Continue," your device will prompt you to create a passkey.
              </p>
            </div>
            
            {precomputedAddress && (
              <div className="p-3 bg-gray-50 dark:bg-gray-800 rounded-md">
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">
                  Your account address will be:
                </p>
                <div className="flex items-center">
                  <span className="text-purple-600 dark:text-blue-400 font-mono">
                    {shortenAddressSm(precomputedAddress)}
                  </span>
                  <CopyIconButton
                    text={precomputedAddress}
                    size={14}
                  />
                </div>
              </div>
            )}
          </div>
        )
      case 4:
        return (
          <div className="space-y-4">
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
              Create Your Account
            </h3>
            <div className="flex items-center justify-center mb-4">
              <CheckCircle2 className="h-12 w-12 text-green-500 mr-2" />
              <p className="text-lg font-medium text-gray-800 dark:text-gray-200">
                Passkey Created Successfully
              </p>
            </div>
            
            <p className="text-gray-600 dark:text-gray-400">
              You're almost done! Now we'll create your Aztec account 
              {wantsToAddEmail ? " and register your email" : ""}.
            </p>
            
            <div className="p-3 bg-purple-50 dark:bg-gray-800 rounded-md text-sm">
              <p className="font-medium mb-2 text-gray-700 dark:text-gray-300">What happens next:</p>
              <ol className="list-decimal pl-5 text-gray-600 dark:text-gray-400 space-y-1">
                <li>We'll deploy your Aztec account on the network</li>
                {wantsToAddEmail && <li>Your email will be registered with your account</li>}
                <li>You'll be able to use your account immediately</li>
              </ol>
            </div>
            
            {precomputedAddress && (
              <div className="p-3 bg-gray-50 dark:bg-gray-800 rounded-md">
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">
                  Account address:
                </p>
                <div className="flex items-center">
                  <span className="text-purple-600 dark:text-blue-400 font-mono">
                    {shortenAddressSm(precomputedAddress)}
                  </span>
                  <CopyIconButton
                    text={precomputedAddress}
                    size={14}
                  />
                </div>
              </div>
            )}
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
        ? "Processing..."
        : step === 2
        ? "Processing..."
        : step === 3
        ? "Creating Passkey..."
        : "Creating Account..."
    }
    
    return step === 1
      ? "Continue"
      : step === 2
      ? "Continue to Passkey"
      : step === 3
      ? "Create Passkey"
      : "Create Account"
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
          {error && !showEmailFlow && (
            <div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
              {error}
            </div>
          )}
        </div>

        <div className="flex flex-col items-center justify-center mt-6">
          {!showEmailFlow && !accountCreated && (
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
          )}
          {step === 1 && !showEmailFlow && !accountCreated && (
            <>
              {IsImportAccount ? (
                <p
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
          {(step !== 1 || showEmailFlow) && !accountCreated && (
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