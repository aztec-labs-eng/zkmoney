import { useEffect } from "react"
import { Loader2, Mail, Info, X } from "lucide-react"
import { CredentialResponse, GoogleLogin } from "@react-oauth/google"
import { useEmail } from "src/hooks"
import { useServiceStatus } from "src/hooks"

interface AddEmailProps {
  opened: boolean
  onClose: () => void
  currentEmail?: string | null
  selectedAddress?: string
}

export function AddEmail({ opened, onClose, currentEmail }: AddEmailProps) {
  const { 
    emailRegistryService, 
    nonce, 
    isProcessing, 
    error, 
    queueId, 
    success,
    handleAddEmailSuccess,
    resetState
  } = useEmail()

  // Use our service status hook to track transactions
  useServiceStatus(emailRegistryService, queueId)

  const isChangingEmail = !!currentEmail

  // Auto-close when email is added successfully
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (success) {
      timer = setTimeout(() => {
        handleClose()
      }, 10000)
    }
    return () => clearTimeout(timer)
  }, [success])

  const handleClose = () => {
    resetState()
    onClose()
  }

  const handleGoogleSuccess = async (credentialResponse: CredentialResponse) => {
    await handleAddEmailSuccess(
      credentialResponse, 
      isChangingEmail, 
      currentEmail || undefined
    );
  }

  const handleGoogleError = () => {
    console.error("Google login failed");
  }

  if (!opened) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm transition-opacity duration-300"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
    >
      <div
        className="w-full max-w-[500px] rounded-xl bg-white dark:bg-gray-800 p-8 text-gray-900 dark:text-white shadow-2xl transition-all duration-300 ease-in-out transform"
        style={{
          boxShadow: "0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)",
        }}
      >
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-100">
            {success
              ? "Email Updated"
              : isChangingEmail
              ? "Change Email"
              : "Add Email to Registry"}
          </h2>
          <button
            onClick={handleClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500 rounded-full p-1 transition-colors duration-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {success ? (
          <div className="flex flex-col items-center space-y-5 text-center py-6">
            <div className="p-3 bg-green-100 dark:bg-green-900/30 rounded-full">
              <Mail className="h-12 w-12 text-green-600 dark:text-green-400" />
            </div>
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-100">
              {isChangingEmail ? "Email Successfully Changed" : "Email Successfully Added"}
            </h3>
            <p className="text-gray-600 dark:text-gray-300 max-w-sm">
              {isChangingEmail
                ? "Your email has been successfully updated in the registry."
                : "Your email has been successfully added to the registry and linked with your account."}
            </p>
            <button
              onClick={handleClose}
              className="mt-8 px-5 py-2.5 font-medium bg-purple-600 dark:bg-blue-600 text-white rounded-lg hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-800 transition-colors duration-200 shadow-md hover:shadow-lg"
            >
              Got it
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center space-y-5 text-center">
            <div className="p-3 bg-purple-100 dark:bg-blue-900/30 rounded-full">
              <Mail className="h-10 w-10 text-purple-600 dark:text-blue-400" />
            </div>
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-100">
              {isChangingEmail ? "Change Email in Registry" : "Add Email to Registry"}
            </h3>
            <p className="text-gray-600 dark:text-gray-300 max-w-sm">
              {isChangingEmail
                ? "Update your email using Google Sign-In. Your old email will be replaced with the new one."
                : "Link your Google account to your Aztec account using the popup at the top right of the screen. This will allow others to find and send assets directly to you using your email address."}
            </p>

            <div className="flex items-center mt-2 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg w-full max-w-md">
              <Info className="h-5 w-5 mr-3 flex-shrink-0 text-blue-500 dark:text-blue-400" />
              <span className="text-sm text-blue-700 dark:text-blue-300 text-left">
                Your email will be securely hashed before storage.
              </span>
            </div>

            {error && (
              <div className="mt-4 rounded-lg bg-red-100 dark:bg-red-900/30 p-4 text-red-700 dark:text-red-200 w-full max-w-md border border-red-200 dark:border-red-800">
                {error}
              </div>
            )}

            <div className="mt-6 w-full">
              {isProcessing ? (
                <div className="flex items-center justify-center p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg">
                  <Loader2 className="mr-3 h-5 w-5 animate-spin text-purple-600 dark:text-blue-400" />
                  <span className="font-medium">
                    {isChangingEmail ? "Changing Email..." : "Adding Email..."}
                  </span>
                </div>
              ) : (
                <div className="space-y-4" style={{ display: "none" }}>
                  <GoogleLogin
                    onSuccess={handleGoogleSuccess}
                    onError={handleGoogleError}
                    useOneTap={true}
                    nonce={nonce}
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}