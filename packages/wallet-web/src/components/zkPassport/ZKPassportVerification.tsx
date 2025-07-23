import { useState, useEffect } from "react"
import { QRCodeSVG } from "qrcode.react"
import { useIdentityRegistry } from "src/hooks/useIdentityRegistry"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { RefreshCw, Shield, Trash2, QrCode, X, Check } from "lucide-react"
import { ZKPassportInfo, ZKPassportInfoButton } from "./Info"
import { useServiceStatus } from "src/hooks"
import { EventEmitter } from "eventemitter3"

export function ZKPassportVerification() {
  const { obsidionAccount } = useAccountContext()
  const [showQRCode, setShowQRCode] = useState(false)
  const [showInfoModal, setShowInfoModal] = useState(false)
  const { pxe } = useNetworkContext()

  const {
    identityRegistryService,
    verificationStatus,
    verificationUrl,
    contractProofData,
    zkIDAdded,
    isLoading,
    error,
    isAddingZkID,
    isRemovingZkID,
    removalSuccess,
    queueId,
    initZKPassport,
    checkExistingZkID,
    addZkIDtoRegistry,
    removeZkIDWithAddress,
    resetError,
  } = useIdentityRegistry()

  // Use our hook to subscribe to service status events
  useServiceStatus(
    identityRegistryService as unknown as EventEmitter<string | symbol, any> | null,
    queueId,
  )

  // Initialize ZKPassport when component mounts
  useEffect(() => {
    initZKPassport()
  }, [initZKPassport])

  // Check if the user already has a zkID when component loads and validate against on-chain state
  useEffect(() => {
    if (obsidionAccount) {
      checkExistingZkID(obsidionAccount)
    }
  }, [identityRegistryService, obsidionAccount, pxe, checkExistingZkID])

  // Auto-close QR code on successful verification
  useEffect(() => {
    if (verificationStatus.verified && verificationStatus.completed) {
      console.log("Verification successful, current QR code state:", showQRCode)

      if (showQRCode) {
        console.log("Auto-closing QR code after successful verification")
        setTimeout(() => {
          setShowQRCode(false)
        }, 500) // Small delay to ensure state updates properly
      }
    }
  }, [verificationStatus.verified, verificationStatus.completed, showQRCode])

  // Function to handle refresh button click
  const handleRefresh = async () => {
    if (obsidionAccount) {
      resetError()
      await checkExistingZkID(obsidionAccount)
    }
  }

  const handleAddZkID = async () => {
    if (obsidionAccount) {
      await addZkIDtoRegistry(obsidionAccount)
    }
  }

  const handleRemoveZkID = async () => {
    if (obsidionAccount) {
      await removeZkIDWithAddress(obsidionAccount)
    }
  }

  if (isLoading) {
    return (
      <div className="border-t border-gray-200 dark:border-gray-700 pt-6 px-4 flex flex-col mb-6">
        <div className="flex justify-between items-start mb-4">
          <div className="flex flex-col">
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
              ZKPassport Verification
            </h3>
            <p className="text-sm text-gray-500 dark:text-gray-400">Loading verification...</p>
          </div>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="pt-6 px-4 flex flex-col mb-6">
        <div className="flex justify-between items-start mb-4">
          <div className="flex flex-col">
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
              ZKPassport Verification
            </h3>
            <p className="text-sm text-red-500 dark:text-red-400">{error}</p>
            <button
              onClick={resetError}
              className="mt-2 px-4 py-2 bg-purple-500 dark:bg-blue-600 text-white rounded-md hover:bg-purple-600 dark:hover:bg-blue-700 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900"
            >
              Try Again
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="pt-6 px-4 flex flex-col mb-6">
      <div className="flex flex-col gap-4 lg:gap-0 lg:flex-row justify-between items-start mb-4">
        <div className="flex flex-col">
          <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
            ZKPassport Verification
          </h3>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Show that you are real human by scanning the QR code
          </p>

          {verificationStatus.completed && (
            <div
              className={`mt-2 flex items-center text-sm ${
                verificationStatus.verified
                  ? "text-green-600 dark:text-green-400"
                  : "text-red-600 dark:text-red-400"
              }`}
            >
              {verificationStatus.verified ? (
                <>
                  <Check className="w-4 h-4 mr-1" /> Verification successful
                </>
              ) : (
                <>
                  <X className="w-4 h-4 mr-1" /> Verification failed
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowQRCode(!showQRCode)}
            className="flex items-center gap-2 px-4 py-2 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900"
          >
            <p>{showQRCode ? "Hide QR" : "Show QR"}</p>
            <QrCode className="w-5 h-5" />
          </button>
          <div className="flex items-center">
            <ZKPassportInfoButton onClick={() => setShowInfoModal(true)} />
          </div>
        </div>
      </div>

      {/* Info Modal */}
      <ZKPassportInfo isOpen={showInfoModal} onClose={() => setShowInfoModal(false)} />

      {showQRCode && (
        <div className="flex flex-col items-center mt-4 p-6 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
          <div className="flex items-center justify-between w-full mb-4">
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Scan this QR code with your ZKPassport app to verify your identity
            </p>
            <button
              onClick={() => setShowQRCode(false)}
              className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="bg-white p-4 rounded-lg">
            <QRCodeSVG value={verificationUrl} size={200} />
          </div>
          {verificationStatus.completed && !verificationStatus.verified && (
            <p className="mt-4 text-sm text-red-500 dark:text-red-400">
              Verification failed. Please try again.
            </p>
          )}
          {verificationStatus.completed && verificationStatus.verified && (
            <p className="mt-4 text-sm text-green-500 dark:text-green-400 flex items-center">
              <Check className="w-4 h-4 mr-1" /> Verification successful
            </p>
          )}
        </div>
      )}

      {/* Removal Success Message */}
      {removalSuccess && (
        <div className="mt-4 p-4 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-900/30 rounded-lg">
          <div className="flex items-center">
            <Check className="w-5 h-5 text-green-500 dark:text-green-400 mr-2" />
            <span className="text-green-700 dark:text-green-400 font-medium">
              ZKPassport ID Successfully Removed
            </span>
          </div>
          <p className="text-sm text-green-600 dark:text-green-500 mt-1">
            Your ZKPassport ID has been successfully removed from the registry.
          </p>
        </div>
      )}

      {/* zkID Management Section */}
      <div className="mt-6">
        {zkIDAdded ? (
          <div className="flex flex-col">
            <div className="flex flex-col gap-4 md:gap-0 md:flex-row items-center justify-between p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
              <div>
                <div className="flex items-center">
                  <Shield className="w-5 h-5 text-green-500 dark:text-green-400 mr-2" />
                  <span className="text-gray-800 dark:text-gray-200 font-medium">
                    ZKPassport ID Added to Registry
                  </span>
                </div>
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                  Your ZKPassport ID has been successfully added to the registry
                </p>
              </div>

              <button
                onClick={handleRemoveZkID}
                className="flex items-center gap-2 px-4 py-2 bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/50 rounded-lg transition-colors"
                disabled={isRemovingZkID}
              >
                {isRemovingZkID ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    Removing...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    Remove
                  </>
                )}
              </button>
            </div>
          </div>
        ) : contractProofData && verificationStatus.verified ? (
          <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
            <div>
              <div className="flex items-center">
                <Shield className="w-5 h-5 text-green-500 dark:text-green-400 mr-2" />
                <span className="text-gray-800 dark:text-gray-200 font-medium">
                  Verification Complete
                </span>
              </div>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                Your identity has been verified. Add your ZKPassport ID to the registry.
              </p>
            </div>
            <button
              onClick={handleAddZkID}
              disabled={isAddingZkID}
              className="flex items-center gap-2 px-4 py-2 bg-purple-500 dark:bg-blue-600 text-white rounded-md hover:bg-purple-600 dark:hover:bg-blue-700 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900"
            >
              {isAddingZkID ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  Adding...
                </>
              ) : (
                <>
                  <Shield className="w-4 h-4" />
                  Add ZKPassport ID to Registry
                </>
              )}
            </button>
          </div>
        ) : (
          <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
            <div className="flex items-center">
              <Shield className="w-5 h-5 text-gray-400 dark:text-gray-500 mr-2" />
              <span className="text-gray-800 dark:text-gray-200 font-medium">
                Verification Required
              </span>
            </div>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
              Scan the QR code with your ZKPassport app to verify your identity.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
