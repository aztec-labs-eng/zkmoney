import { useState, useEffect, useRef } from "react"
import { Loader2, PartyPopper, User, Key, ArrowLeft, Info } from "lucide-react"
import { GoogleLogin } from "@react-oauth/google"
import { useAccountContext, useAssetContext, useNetworkContext } from "src/contexts"
import { shortenAddress } from "src/utils"
import { obsidionLogoDark3 } from "src/assets"
import { PublicKeyRegistry, prepareJwtFromGoogle } from "@obsidion/kernel"
import { useEmail } from "src/hooks"
import { CopyIconButton } from ".."
import { AddressStorage, EmailStorage, TransactionService, NetworkStorage } from "src/backend"
import { EmailParams, HashParams } from "src/types/account"
import * as Sentry from "@sentry/react"

// TODO: add option "use existing passkey" in account create flow...?
// then ppl can use their yubikey or face id or something for a new obsidion account.

export function AccountCreate({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const {
    accountExists,
    createAccount,
    createSecretKey,
    queueId,
    deploymentStatus,
    setDeploymentStatus,
  } = useAccountContext()
  const { loadAssets } = useAssetContext()
  const { pxe } = useNetworkContext()
  const { emailRegistryService } = useEmail()
  const isProd = NetworkStorage.isProd()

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

  const handleCreateAccount = async () => {
    if (isLoading) return;

    const transaction = Sentry.startInactiveSpan({
      name: "Account Creation",
      op: "account.create",
      attributes: { "transaction.op": "account.create" },
    });

    if (!transaction) {
      console.error("Sentry: Failed to create Sentry span for Account Creation.");
      return;
    }

    const phaseTimings: Record<string, number> = {
      crafting: 0,
      feeSponsorship: 0,
      simulation: 0,
      proving: 0,
      sending: 0,
      mining: 0,
    };
    let phaseStartTime = Date.now();
    let currentPhase = "";

    const handleStatusUpdate = (status: string) => {
      const now = Date.now();
      if (currentPhase) {
        phaseTimings[currentPhase] = now - phaseStartTime;
      }
      phaseStartTime = now;
      currentPhase = status.toLowerCase().replace(/\s+/g, "_").replace(/\./g, "");
      if (isProd && (status === "Simulating transaction..." || status === "Proving transaction...")) {
        setStatus(status + " ( This may take more than a minute )")
      } else {
        setStatus(status);
      }
      setDeploymentStatus(status);
    };

    setError(null);
    setIsLoading(true);
    const currentEmailParams = emailParamsRef.current;
    const currentHashParams = hashParamsRef.current;

    if (isImportAccount) {
      if (devMode) {
        setError("Importing dev accounts is not supported yet");
        setIsLoading(false);
        transaction.setStatus({ code: 2, message: "cancelled" });
        transaction.end();
        return;
      }
      if (currentEmailParams) {
        setError("Importing accounts with email is not supported yet");
        setIsLoading(false);
        transaction.setStatus({ code: 2, message: "cancelled" });
        transaction.end();
        return;
      }
    }

    try {
      // Enable transaction monitoring to ensure we capture account creation transactions
      TransactionService.enableMonitoring()

      // 1. Create passkey
      setStatus(`Creating ${devMode ? "signer" : "passkey"}...`)

      await createSecretKey(devMode ? 5 : 1, isImportAccount)

      // 2. Create account
      setStatus(`Creating ${isImportAccount ? "imported" : "new"} account...`)
      const address = await createAccount(
        isImportAccount,
        currentEmailParams,
        handleStatusUpdate
      );
      if (!address) throw new Error("Failed to create account");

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

      setStatus("Finalizing...");
      loadAssets();
      setAccountAddress(address);
      setAccountCreated(true);
      setStatus("");

      if (currentPhase) {
        phaseTimings[currentPhase] = Date.now() - phaseStartTime;
      }

      transaction.setAttribute("accountCreationStatus", "success");
      for (const [key, value] of Object.entries(phaseTimings)) {
        transaction.setAttribute(`timing.${key}`, value);
      }
      transaction.setStatus({ code: 1, message: "ok" });

    } catch (err) {
      console.error("Failed to create account: ", err);
      setError(`Failed to create account: ${err instanceof Error ? err.message : "Unknown error"}`);
      emailParamsRef.current = undefined;
      hashParamsRef.current = undefined;

      transaction.setAttribute("accountCreationStatus", "error");
      if (err instanceof Error) {
        transaction.setAttribute("error.message", err.message);
        if (err.stack) transaction.setAttribute("error.stack", err.stack);
      } else {
        transaction.setAttribute("error.message", "Unknown error");
      }
      for (const [key, value] of Object.entries(phaseTimings)) {
        transaction.setAttribute(`timing.${key}`, value);
      }
      transaction.setStatus({ code: 2, message: "internal_error" });

      Sentry.captureException(err, {
        contexts: {
          accountCreation: {
            isImportAccount,
            devMode,
            hasEmailParams: !!currentEmailParams,
          },
          transaction: { traceId: transaction.spanContext().traceId },
        },
      });
    } finally {
      setDevMode(false);
      setIsLoading(false);
      transaction.end();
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
            {queueId && (
              <p className="text-sm text-blue-500 dark:text-blue-400 mt-2">
                You can track the status of your transaction in the transactions page.
              </p>
            )}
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
                <div className="flex items-center gap-2">
                  <h3 className="text-md font-semibold text-gray-900 dark:text-white">
                    Sign in with Google
                  </h3>
                  <svg
                    width="18"
                    height="18"
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 48 48"
                  >
                    <path
                      fill="#FFC107"
                      d="M43.611,20.083H42V20H24v8h11.303c-1.649,4.657-6.08,8-11.303,8c-6.627,0-12-5.373-12-12c0-6.627,5.373-12,12-12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C12.955,4,4,12.955,4,24c0,11.045,8.955,20,20,20c11.045,0,20-8.955,20-20C44,22.659,43.862,21.35,43.611,20.083z"
                    />
                    <path
                      fill="#FF3D00"
                      d="M6.306,14.691l6.571,4.819C14.655,15.108,18.961,12,24,12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C16.318,4,9.656,8.337,6.306,14.691z"
                    />
                    <path
                      fill="#4CAF50"
                      d="M24,44c5.166,0,9.86-1.977,13.409-5.192l-6.19-5.238C29.211,35.091,26.715,36,24,36c-5.202,0-9.619-3.317-11.283-7.946l-6.522,5.025C9.505,39.556,16.227,44,24,44z"
                    />
                    <path
                      fill="#1976D2"
                      d="M43.611,20.083H42V20H24v8h11.303c-0.792,2.237-2.231,4.166-4.087,5.571c0.001-0.001,0.002-0.001,0.003-0.002l6.19,5.238C36.971,39.205,44,34,44,24C44,22.659,43.862,21.35,43.611,20.083z"
                    />
                  </svg>
                </div>

                <div className="text-xs bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-300 px-2 py-1 rounded">
                  Optional
                </div>
              </div>

              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                Connect your email address to receive payments securely and directly via email.
                Login via the Google prompt in the top-right corner of the page.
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
                    <div className="hidden flex justify-center">
                      <GoogleLogin
                        onSuccess={handleGoogleSuccess}
                        onError={handleGoogleError}
                        nonce={nonce}
                        useOneTap={true}
                        type="standard"
                        shape="pill"
                        theme="filled_black"
                        size="large"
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
              onClick={handleCreateAccount}
              disabled={isLoading}
              className="w-full px-4 py-3 bg-purple-600 text-white rounded-lg hover:bg-purple-700 dark:bg-blue-600 dark:hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center mt-6"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                  {deploymentStatus || status || "Creating account..."}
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
