import { X, Search, Shield, RefreshCw, Info, AlertCircle } from "lucide-react"
import { useState, useEffect } from "react"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { AztecAddress } from "@aztec/aztec.js"
import { useEmail } from "src/hooks"
import { useIdentityRegistry } from "src/hooks/useIdentityRegistry"

interface CreateEntryModalProps {
  opened: boolean
  onClose: () => void
  onSave: (name: string, address: string, email?: string, verified?: boolean) => void
}

export function CreateEntry(
  { opened, onClose, onSave }: CreateEntryModalProps = {
    opened: false,
    onClose: () => {},
    onSave: () => {},
  },
) {
  const { pxe } = useNetworkContext()
  const [name, setName] = useState("")
  const [address, setAddress] = useState("")
  const [email, setEmail] = useState("")
  const [isSearching, setIsSearching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { emailRegistryService } = useEmail()
  const [isVerifyingIdentity, setIsVerifyingIdentity] = useState(false)
  const [isVerified, setIsVerified] = useState<boolean | null>(null)
  const { identityRegistryService } = useIdentityRegistry()
  const { kernelAccount } = useAccountContext()
  const [isEmailVerified, setIsEmailVerified] = useState(false)

  // Reset all form state
  const resetForm = () => {
    setName("")
    setAddress("")
    setEmail("")
    setError(null)
    setIsVerified(null)
    setIsEmailVerified(false)
    setIsSearching(false)
    setIsVerifyingIdentity(false)
  }

  // Handle modal close with reset
  const handleClose = () => {
    resetForm()
    onClose()
  }

  // Reset verification status when address changes
  useEffect(() => {
    setIsVerified(null)
  }, [address])

  // Reset email verification when email changes
  useEffect(() => {
    setIsEmailVerified(false)
  }, [email])

  const handleVerifyIdentity = async () => {
    if (!address || !identityRegistryService || !pxe) {
      setError("Missing required data to verify identity")
      return
    }

    setIsVerifyingIdentity(true)
    setError(null)

    try {
      // Convert string address to AztecAddress
      let aztecAddress
      try {
        aztecAddress = AztecAddress.fromString(address)
      } catch (error) {
        console.error("Invalid address format:", error)
        setError("Invalid address format")
        setIsVerified(false)
        setIsVerifyingIdentity(false)
        return
      }

      if (!aztecAddress) {
        setError("Invalid address")
        setIsVerified(false)
        setIsVerifyingIdentity(false)
        return
      }

      if (!pxe) {
        setError("PXE not found")
        setIsVerified(false)
        setIsVerifyingIdentity(false)
        return
      }

      try {
        // Use the checkOtherUserZkID method to check if the address is verified
        // Using type assertion to avoid TypeScript errors if the method isn't in the type definitions
        const service = identityRegistryService as any
        const isValid = await service.checkOtherUserZkID(kernelAccount, aztecAddress)
        console.log("Address verification status:", isValid)
        setIsVerified(isValid)
      } catch (error) {
        console.error("Failed to check verification status:", error)
        setError("Failed to verify identity. The identity registry may not be available.")
        setIsVerified(null)
      }
    } catch (error) {
      console.error("Error in verification check:", error)
      setError("An unexpected error occurred during verification")
      setIsVerified(null)
    } finally {
      setIsVerifyingIdentity(false)
    }
  }

  if (!opened) return null

  const handleFindAddress = async () => {
    if (!emailRegistryService || !email || !pxe || !kernelAccount) return

    setIsSearching(true)
    setError(null) // Clear any previous errors
    setIsEmailVerified(false)

    try {
      const associatedAddress = await emailRegistryService.getRegisteredAddress(email, kernelAccount)
      if (associatedAddress) {
        const aztecAddress = AztecAddress.fromString(associatedAddress)
        await pxe.registerSender(aztecAddress)
        setAddress(associatedAddress)
        setIsEmailVerified(true)
      } else {
        throw new Error("No account found with this email address")
      }
    } catch (error) {
      console.error("Failed to find address:", error)
      setError(error instanceof Error ? error.message : "Failed to find address")
      setIsEmailVerified(false)
    } finally {
      setIsSearching(false)
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    
    // If email is provided but not verified, prevent form submission
    if (email && !isEmailVerified) {
      setError("Cannot add contact with unverified email. Please verify email by clicking 'Find' or remove the email.")
      return
    }
    
    if (!pxe) return
    
    try {
      pxe.registerSender(AztecAddress.fromString(address))
      onSave(name, address, isEmailVerified ? email : undefined, isVerified || undefined)
      resetForm()
      onClose()
    } catch (error) {
      setError("Invalid address format")
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[600px] rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Add contact</h2>
          <button
            onClick={handleClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <X className="h-6 w-6" />
            <span className="sr-only">Close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <label
              htmlFor="name"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Name <span className="text-purple-600 dark:text-blue-400">*</span>
            </label>
            <input
              id="name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200"
            />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="email"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Email
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={`w-full rounded-md border-2 ${
                    email && !isEmailVerified
                      ? "border-red-300 dark:border-red-600"
                      : email && isEmailVerified
                      ? "border-green-300 dark:border-green-600"
                      : "border-gray-300 dark:border-gray-600"
                  } p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200`}
                />
                {email && isEmailVerified && (
                  <div className="absolute right-3 top-1/2 transform -translate-y-1/2 flex items-center text-green-600 dark:text-green-400 tooltip-container">
                    <Shield className="h-5 w-5 fill-green-500 dark:fill-green-400" />
                    <span className="tooltip-text">Email verified with address</span>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={handleFindAddress}
                disabled={!email || isSearching}
                className="flex items-center gap-2 rounded-md bg-purple-50 px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-100 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-blue-900 dark:text-white dark:hover:bg-blue-800"
              >
                <Search className="h-4 w-4" />
                {isSearching ? "Finding..." : "Find"}
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <label
              htmlFor="address"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Address <span className="text-purple-600 dark:text-blue-400">*</span>
              <span className="tooltip-container ml-1 inline-flex items-center">
                <Info className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                <span className="tooltip-text w-72 bg-black text-xs leading-tight">
                  <p className="mt-1">Verifying identity confirms that the </p>
                  <p>address owner has linked verifiable credentials </p>
                  <p className="mb-1">to their account using zkPassport.</p>
                </span>
              </span>
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  id="address"
                  type="text"
                  required
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200"
                />
                {address && isVerified !== null && (
                  <div className="absolute right-3 top-1/2 transform -translate-y-1/2 flex items-center">
                    {isVerified ? (
                      <div className="flex items-center text-green-600 dark:text-green-400 tooltip-container">
                        <Shield className="w-5 h-5 fill-green-500 dark:fill-green-400" />
                        <span className="tooltip-text">Identity verified with zkPassport</span>
                      </div>
                    ) : (
                      <div className="flex items-center text-gray-400 dark:text-gray-500 tooltip-container">
                        <Shield className="w-5 h-5" />
                        <span className="tooltip-text">Not verified with zkPassport</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={handleVerifyIdentity}
                disabled={!address || isVerifyingIdentity}
                className={`flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
                  isVerified === true
                    ? "bg-green-100 text-green-700 hover:bg-green-200 dark:bg-green-900/30 dark:text-green-400 dark:hover:bg-green-900/50"
                    : isVerified === false
                    ? "bg-red-100 text-red-700 hover:bg-red-200 dark:bg-red-900/30 dark:text-red-400 dark:hover:bg-red-900/50"
                    : "bg-purple-50 text-purple-600 hover:bg-purple-100 dark:bg-blue-900 dark:text-white dark:hover:bg-blue-800"
                } disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                {isVerifyingIdentity ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    Verifying...
                  </>
                ) : isVerified === true ? (
                  <>
                    <Shield className="h-4 w-4 fill-green-500 dark:fill-green-400" />
                    Verified
                  </>
                ) : isVerified === false ? (
                  <>
                    <Shield className="h-4 w-4 fill-red-200 stroke-red-500 dark:fill-red-900 dark:stroke-red-400" />
                    Not Verified
                  </>
                ) : (
                  <>
                    <Shield className="h-4 w-4" />
                    Verify Identity
                  </>
                )}
              </button>
            </div>
          </div>

          {error && (
            <div className="my-4 p-2 text-center rounded-sm bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-200">
              {error}
            </div>
          )}

          <div className="mt-6 flex justify-end space-x-4">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-50 dark:text-blue-400 dark:hover:bg-blue-900"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-purple-50 px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-100 dark:bg-blue-900 dark:text-white dark:hover:bg-blue-800"
            >
              Save
            </button>
          </div>
        </form>
      </div>

      <style>
        {`
          .tooltip-container {
            position: relative;
          }
          .tooltip-container:hover .tooltip-text {
            visibility: visible;
            opacity: 1;
          }
          .tooltip-text {
            visibility: hidden;
            opacity: 0;
            position: absolute;
            top: -30px;
            right: 0;
            background-color: #333;
            color: white;
            padding: 8px 10px;
            border-radius: 4px;
            font-size: 12px;
            white-space: normal;
            transition: opacity 0.2s;
            z-index: 10;
            line-height: 1.4;
          }
        `}
      </style>
    </div>
  )
}
