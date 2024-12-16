"use client"
import { useState, useEffect, useRef } from "react"
import { Loader2, PartyPopper } from "lucide-react"
import { shortenAddressSm } from "src/utils"
import { useAccount, useAsset } from "src/hooks"

// TODO: create `useCreateAccount` hook, then we don't need duplicate code here and in AccountCreate.tsx
export function Login({ handleLogin }: { handleLogin: (secretKey: string) => void }) {
  const { masterSecretKey, createAccount, createSecretKey } = useAccount()
  const [step, setStep] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [accountCreated, setAccountCreated] = useState(false)
  const [accountAddress, setAccountAddress] = useState<string | null>(null)
  const [IsImportAccount, setIsImportAccount] = useState(false)

  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    // Remove focus from the button when step changes
    if (buttonRef.current) {
      buttonRef.current.blur()
    }
  }, [step])

  useEffect(() => {
    let timer: NodeJS.Timeout
    if (accountCreated) {
      timer = setTimeout(() => {
        handleClose()
      }, 10000)
    }
    return () => clearTimeout(timer)
  }, [accountCreated])

  // console.log("step in AccountCreate: ", step);
  const handleNext = async () => {
    if (isLoading) return
    console.log("handleNext...")
    setError(null)

    if (step === 1) {
      console.log("step 1")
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
      await handleAccountCreate()
    }
  }

  const handleAccountCreate = async () => {
    setError(null)
    setIsLoading(true)

    let accountAddress: string | undefined
    try {
      accountAddress = await createAccount(IsImportAccount)
      // await loadAssets()
      setAccountCreated(true)
      if (!accountAddress) return
      setAccountAddress(accountAddress)
    } catch (err) {
      setError("Failed to create account. Please try again.")
    } finally {
      setIsLoading(false)
    }
  }

  const handleClose = () => {
    console.log("handleClose...")
    setStep(1)
    setError(null)
    setAccountCreated(false)
    setAccountAddress(null)

    if (!masterSecretKey) return
    handleLogin(masterSecretKey.toString())
    console.log("handleClose done...")
  }

  const handleSwitchCreateImport = () => {
    setIsImportAccount(!IsImportAccount)
    setError(null)
  }

  const handleBack = () => {
    setError(null)
    setStep(step - 1)
  }

  return (
    <>
      {IsImportAccount ? (
        <h2 className="text-xl font-normal text-gray-800 dark:text-white">
          {accountCreated ? "Account Imported" : "Import Account"}
        </h2>
      ) : (
        <h2 className="text-xl text-center font-normal text-gray-800 dark:text-white">
          {accountCreated ? "Account Created" : "No Account Found"}
        </h2>
      )}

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
          <div className="space-y-6 items-center text-center">
            {step === 1 && (
              <div>
                {IsImportAccount ? (
                  <p className="p-4 mb-4 text-sm text-center dark:text-white">
                    Recover your passkey credentials to import an Obsidion account. <br />
                    Note that, currently, you can't import Aztec accounts created by other wallets.
                  </p>
                ) : (
                  <p className="p-4 mb-4 text-sm text-center dark:text-white">
                    Create a passkey credential and <br /> deploy a new Aztec account. <br />
                    <a
                      href="https://docs.aztec.network/aztec/concepts/accounts/keys"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline text-purple-600 hover:text-purple-700 dark:text-blue-400 dark:hover:text-blue-300 transition-colors"
                    >
                      Learn more about keys in Aztec.
                    </a>
                  </p>
                )}
              </div>
            )}

            {step === 2 && (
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
            )}

            {error && (
              <div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
                {error}
              </div>
            )}
          </div>

          <div className="flex flex-col items-center justify-center mt-6 absolute bottom-8 left-8 right-8">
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
    </>
  )
}
