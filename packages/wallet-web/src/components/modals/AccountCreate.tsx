import { useState, useEffect, useRef } from "react"
import { Loader2, PartyPopper, Info, CheckCircle2 } from "lucide-react"
import { useAccountContext, useAssetContext } from "src/contexts"
import { shortenAddress, shortenAddressSm } from "src/utils"
import { obsidionLogoDark3 } from "src/assets"
import { CopyIconButton } from ".."

// TODO: add option "use existing passkey" in account create flow...?
// then ppl can use their yubikey or face id or something for a new obsidion account.

export function AccountCreate({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { accountExists, createAccount, createSecretKey } = useAccountContext()
  const { loadAssets } = useAssetContext()
  const [step, setStep] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [accountCreated, setAccountCreated] = useState(false)
  const [accountAddress, setAccountAddress] = useState<string | null>(null)
  const [IsImportAccount, setIsImportAccount] = useState(false)
  const [precomputedAddress, setPrecomputedAddress] = useState<string | null>(null)
  const [devMode, setDevMode] = useState(false)

  const buttonRef = useRef<HTMLButtonElement>(null)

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

  // console.log("step in AccountCreate: ", step);
  const handleNext = async () => {
    if (isLoading) return
    console.log("handleNext...")
    setError(null)

    if (step === 1) {
      console.log("step 1")
      try {
        setIsLoading(true)
        const precomputedAddr = await createSecretKey(devMode ? 5 : 1, IsImportAccount)
        console.log("precomputedAddr in AccountCreate: ", precomputedAddr)
        if (precomputedAddr) {
          setPrecomputedAddress(precomputedAddr)
        }
        setStep(2)
      } catch (err) {
        console.error("Failed to create secret key: ", err)
        setError(IsImportAccount ? "Failed to recover Passkey" : "Failed to create new Passkey")
      } finally {
        setIsLoading(false)
      }
    } else if (step === 2) {
      await handleAccountCreate()
    }
  }

  const handleAccountCreate = async () => {
    setError(null)
    setIsLoading(true)

    let accountAddress: string | undefined
    try {
      accountAddress = await createAccount(IsImportAccount)
      await loadAssets()
      setAccountCreated(true)
      if (!accountAddress) return
      setAccountAddress(accountAddress)
    } catch (err) {
      console.error("Failed to create account: ", err)
      setError("Failed to create account. Please try again.")
    } finally {
      setIsLoading(false)
    }
  }

  const handleClose = () => {
    setStep(1)
    setError(null)
    setAccountCreated(false)
    setAccountAddress(null)
    onClose()
  }

  const handleSwitchCreateImport = () => {
    setIsImportAccount(!IsImportAccount)
    setError(null)
  }

  const handleBack = () => {
    setError(null)
    setStep(step - 1)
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

        {accountCreated ? (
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
        ) : (
          <>
            <div className="space-y-6">
              {step === 1 && (
                <div>
                  {IsImportAccount ? (
                    <div className="flex flex-col space-y-4 items-center justify-center mb-4 p-4">
                      <img src={obsidionLogoDark3} alt="Obsidion Logo" className="w-10 h-10" />
                      <p className="p-4 mb-4 text-sm text-center dark:text-white">
                        Recover your passkey to import an Obsidion account. <br />
                        *You can't import Aztec accounts created by other wallets.
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-col space-y-4 items-center justify-center mb-4 p-4">
                      <img src={obsidionLogoDark3} alt="Obsidion Logo" className="w-10 h-10" />
                      {!accountExists && (
                        <p className="text-sm text-center dark:text-white">
                          <strong className="text-lg block mb-1 text-gray-800 dark:text-gray-200">
                            Welcome to Obsidion Wallet!
                          </strong>
                        </p>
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
                      <div className="flex items-center gap-2 mt-4">
                        <div className="relative group">
                          <Info className="h-4 w-4 text-gray-500 cursor-help" />
                          <div className="absolute bottom-full transform mb-2 hidden group-hover:block w-96 p-4 bg-white dark:bg-gray-900 text-gray-900 dark:text-white text-xs rounded shadow-lg border border-gray-200 dark:border-gray-700">
                            Devmode deploys passkey-less account with no tx signature validation.
                            Suitable not only for device with no passkey support but also for
                            testing and development.
                          </div>
                        </div>
                        <p className="text-sm dark:text-white">Enable Dev Mode</p>
                        <div>
                          <input
                            type="checkbox"
                            checked={devMode}
                            onChange={() => setDevMode(!devMode)}
                            className="sr-only" // Hide actual checkbox but keep it accessible
                          />
                          <div
                            onClick={() => setDevMode(!devMode)}
                            className={`w-4 h-4 flex items-center justify-center rounded-sm border ${
                              devMode
                                ? "border-purple-500 dark:border-blue-500 bg-purple-500 dark:bg-blue-500"
                                : "border-gray-400 dark:border-gray-600"
                            }`}
                          >
                            {devMode && <CheckCircle2 className="h-3 w-3 text-white" />}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {step === 2 && (
                <div className="space-y-4">
                  <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200">
                    Confirm Account {IsImportAccount ? "Import" : "Creation"}
                  </h3>
                  <div className="flex flex-col gap-2">
                    <p className="text-gray-600 dark:text-gray-400">
                      {IsImportAccount
                        ? "Your passkey credential is recovered. Complete the import process?"
                        : devMode
                        ? "You're creating a dev mode account without passkey. Proceed to create an account?"
                        : "Your passkey credential is created. Proceed to create an account?"}
                    </p>
                    {precomputedAddress && (
                      <div className="flex items-center gap-1">
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                          Precomputed Address: {shortenAddress(precomputedAddress)}
                        </p>
                        <CopyIconButton size={4} text={precomputedAddress} />
                      </div>
                    )}
                  </div>
                </div>
              )}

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
                    {step === 1
                      ? IsImportAccount
                        ? "Recovering Passkey..."
                        : devMode
                        ? "Preparing Dev Account..."
                        : "Creating Passkey..."
                      : step === 2
                      ? IsImportAccount
                        ? "Importing Account..."
                        : "Creating Account..."
                      : ""}
                  </div>
                ) : step === 2 ? (
                  "Confirm"
                ) : (
                  "Next"
                )}
              </button>
              {step === 2 && isLoading && (
                <p className="text-sm text-gray-600 dark:text-gray-400 mt-4">
                  Do not reload the page while creating account.
                </p>
              )}
              {step === 1 && (
                <>
                  {IsImportAccount ? (
                    <p
                      onClick={handleSwitchCreateImport}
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
          </>
        )}
      </div>
    </div>
  )
}
