import { useState, useEffect } from "react"
import { Info, Loader2, Shield, X } from "lucide-react"
import { QRCodeSVG } from "qrcode.react"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { useIdentityRegistry } from "src/hooks/useIdentityRegistry"
import { useServiceStatus } from "src/hooks"
import { IdentityStorage } from "src/backend"
import { EventEmitter } from "eventemitter3"

interface UnlinkIdentityProps {
  opened: boolean
  onClose: () => void
}

export function UnlinkIdentity({ opened, onClose }: UnlinkIdentityProps) {
  const { obsidionAccount } = useAccountContext()
  const { pxe } = useNetworkContext()
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [identityUnlinked, setIdentityUnlinked] = useState(false)
  const [showQRCode, setShowQRCode] = useState(false)

  // Get all the state and functions from our enhanced hook
  const {
    identityRegistryService,
    verificationStatus,
    verificationUrl,
    contractProofData,
    error,
    queueId,
    initZKPassport,
    removeZkIDWithProof,
    resetError,
  } = useIdentityRegistry()

  // Use service status hook to track transaction status
  useServiceStatus(
    identityRegistryService as unknown as EventEmitter<string | symbol, any> | null,
    queueId,
  )

  // Initialize ZKPassport when modal is opened
  useEffect(() => {
    if (opened) {
      initZKPassport()
    }
  }, [opened, initZKPassport])

  // Auto-close when identity is unlinked
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (identityUnlinked) {
      timer = setTimeout(() => {
        handleClose()
      }, 10000)
    }
    return () => clearTimeout(timer)
  }, [identityUnlinked])

  // Auto-close QR code on successful verification
  useEffect(() => {
    if (verificationStatus.verified && verificationStatus.completed && showQRCode) {
      setTimeout(() => {
        setShowQRCode(false)
      }, 1000)
    }
  }, [verificationStatus.verified, verificationStatus.completed, showQRCode])

  const handleClose = () => {
    resetError()
    setIdentityUnlinked(false)
    setShowQRCode(false)
    onClose()
  }

  const handleUnlinkIdentity = async () => {
    if (!identityRegistryService || !obsidionAccount || !pxe) {
      return
    }

    if (!contractProofData || !verificationStatus.zkID) {
      return
    }

    setIsSubmitting(true)
    try {
      const success = await removeZkIDWithProof(obsidionAccount)

      if (success) {
        // Check if the removed zkID is for the current account and remove from local storage if so
        const currentAccountAddress = obsidionAccount.getAddress().toString()
        const storedIdentity = await IdentityStorage.getIdentity(currentAccountAddress)

        console.log("storedIdentity", storedIdentity)
        console.log("zkID", verificationStatus.zkID.toString())

        if (storedIdentity && storedIdentity.zkIDValue === verificationStatus.zkID.toString()) {
          console.log("Removing identity from local storage for account:", currentAccountAddress)
          IdentityStorage.clearIdentityCache(currentAccountAddress)
        }

        console.log("Identity unlink transaction completed")
        setIdentityUnlinked(true)
      }
    } catch (err) {
      console.error("Failed to unlink identity:", err)
    } finally {
      setIsSubmitting(false)
    }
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
            {identityUnlinked ? "Identity Unlinked" : "Unlink Identity"}
          </h2>
          <button
            onClick={handleClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500 rounded-full p-1 transition-colors duration-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {identityUnlinked ? (
          <div className="flex flex-col items-center space-y-5 text-center py-6">
            <div className="p-3 bg-green-100 dark:bg-green-900/30 rounded-full">
              <Shield className="h-12 w-12 text-green-600 dark:text-green-400" />
            </div>
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-100">
              Identity Successfully Unlinked
            </h3>
            <p className="text-gray-600 dark:text-gray-300 max-w-sm">
              Your identity has been successfully unlinked from the registry.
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
              <Shield className="h-10 w-10 text-purple-600 dark:text-blue-400" />
            </div>
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-100">
              Unlink Identity from Registry
            </h3>
            <p className="text-gray-600 dark:text-gray-300 max-w-sm">
              By providing proof of your identity through zkPassport, you can unlink it from another
              account.
            </p>

            <div className="flex items-center mt-2 p-3 bg-yellow-50 dark:bg-yellow-900/20 rounded-lg w-full max-w-md">
              <Info className="h-5 w-5 mr-3 flex-shrink-0 text-yellow-500 dark:text-yellow-400" />
              <span className="text-sm text-yellow-700 dark:text-yellow-300 text-left">
                You must use the same passport that was used to create the identity.
              </span>
            </div>

            {error && (
              <div className="mt-4 rounded-lg bg-red-100 dark:bg-red-900/30 p-4 text-red-700 dark:text-red-200 w-full max-w-md border border-red-200 dark:border-red-800">
                {error}
              </div>
            )}

            <div className="mt-6 w-full">
              {isSubmitting ? (
                <div className="flex items-center justify-center p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg">
                  <Loader2 className="mr-3 h-5 w-5 animate-spin text-purple-600 dark:text-blue-400" />
                  <span className="font-medium">Unlinking Identity...</span>
                </div>
              ) : showQRCode ? (
                <div className="flex flex-col items-center space-y-4">
                  <div className="bg-white p-4 rounded-lg">
                    <QRCodeSVG value={verificationUrl} size={200} />
                  </div>
                  <p className="text-sm text-gray-600 dark:text-gray-400">
                    Scan this QR code with your zkPassport app to verify your identity
                  </p>
                  <button
                    onClick={() => setShowQRCode(false)}
                    className="px-4 py-2 text-sm bg-gray-200 dark:bg-gray-700 rounded-md hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
                  >
                    Cancel
                  </button>
                </div>
              ) : verificationStatus.completed &&
                verificationStatus.verified &&
                contractProofData ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-center p-3 bg-green-50 dark:bg-green-900/20 rounded-lg">
                    <div className="mr-3 p-1 bg-green-100 dark:bg-green-800/30 rounded-full">
                      <Shield className="h-5 w-5 text-green-600 dark:text-green-400" />
                    </div>
                    <span className="font-medium text-green-700 dark:text-green-300">
                      Verification Successful
                    </span>
                  </div>
                  <button
                    onClick={handleUnlinkIdentity}
                    className="w-full mt-4 px-5 py-3 font-medium bg-purple-600 dark:bg-blue-600 text-white rounded-lg hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 transition-colors duration-200 shadow-md hover:shadow-lg"
                  >
                    Unlink Identity
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setShowQRCode(true)}
                  className="w-full mt-4 flex items-center justify-center px-5 py-3 bg-white text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:bg-gray-700 dark:text-gray-200 dark:border-gray-600 dark:hover:bg-gray-600 transition-colors duration-200 shadow-sm"
                >
                  <Shield className="w-5 h-5 mr-3" />
                  Verify with zkPassport
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
