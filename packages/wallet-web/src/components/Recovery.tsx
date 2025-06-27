import { useState, useEffect } from "react"
import {
  KeyRound,
  Shield,
  Mail,
  User,
  AlertCircle,
  CheckCircle,
  Loader2,
  Download,
  Wifi,
  WifiOff,
  QrCode,
  X,
} from "lucide-react"
import { useAccountContext } from "src/contexts"
import { useRecoveryBridge } from "src/hooks/useRecoveryBridge"
import { CredentialResponse } from "@react-oauth/google"
import { useEmail } from "src/hooks/useEmail"
import { useAccount } from "src/hooks/useAccount"
import { useIdentityRegistry } from "src/hooks/useIdentityRegistry"
import { QRCodeSVG } from "qrcode.react"
import { GoogleSignInButton } from "./GoogleSignInButton"

//this page uses the Obsidion bridge to communicate with the recovery service
//proving is done on the server, not the client

export function Recovery() {
  const { kernelAccount } = useAccountContext()
  const {
    isProcessing,
    error,
    success,
    isConnected,
    isConnecting,
    connectToBridge,
    disconnectFromBridge,
    addRecoveryMethod,
    recoverWithJWT,
    recoverWithZKPassport,
    getRecoveryServiceInfo,
    clearRecoveryData,
    resetState,
    clearAllRecoveryConnections,
  } = useRecoveryBridge()
  const { nonce } = useEmail()
  const { recoverAccountWithWebAuthn } = useAccount()
  const {
    verificationStatus,
    verificationUrl,
    contractProofData,
    initZKPassport,
    resetError: resetZKPassportError,
    getRawProofs,
  } = useIdentityRegistry()

  const [activeTab, setActiveTab] = useState<"setup" | "recover">("setup")
  const [recoveryServiceInfo, setRecoveryServiceInfo] = useState<any>(null)
  const [isLoadingInfo, setIsLoadingInfo] = useState(false)
  const [recoveredMasterKey, setRecoveredMasterKey] = useState<string | null>(null)
  const [recoveredSalt, setRecoveredSalt] = useState<number | string | null>(null)
  const [isImportingAccount, setIsImportingAccount] = useState(false)
  const [importStatus, setImportStatus] = useState<string>("")
  const [accountImported, setAccountImported] = useState(false)
  const [customConnectionString, setCustomConnectionString] = useState<string>("")

  // Recovery method selection
  const [setupMethod, setSetupMethod] = useState<"google" | "zkpassport">("google")
  const [recoverMethod, setRecoverMethod] = useState<"google" | "zkpassport">("google")

  // ZKPassport QR code display
  const [showZKPassportQR, setShowZKPassportQR] = useState(false)

  // ZKPassport recovery form data
  const [recoveryForm, setRecoveryForm] = useState({
    firstName: "",
    lastName: "",
    dob: "",
  })

  // Load recovery service info on component mount
  useEffect(() => {
    loadRecoveryServiceInfo()
  }, [])

  // Initialize ZKPassport on component mount
  useEffect(() => {
    initZKPassport()
  }, [initZKPassport])

  // Load recovery service info when bridge becomes connected
  useEffect(() => {
    if (isConnected && !recoveryServiceInfo) {
      console.log("🔗 Bridge connected, loading recovery service info...")
      loadRecoveryServiceInfo()
    }
  }, [isConnected, recoveryServiceInfo])

  // Reset state when switching tabs
  useEffect(() => {
    resetState()
    setRecoveredMasterKey(null)
  }, [activeTab, resetState])

  const loadRecoveryServiceInfo = async () => {
    setIsLoadingInfo(true)
    try {
      const info = await getRecoveryServiceInfo()
      if (info) {
        setRecoveryServiceInfo(info)
      } else {
        console.log("📋 Recovery service info: Bridge not connected, will load after connection")
        setRecoveryServiceInfo(null)
      }
    } catch (err) {
      console.error("Failed to load recovery service info:", err)
      setRecoveryServiceInfo(null)
    } finally {
      setIsLoadingInfo(false)
    }
  }

  const handleAddRecoverySuccess = async (credentialResponse: CredentialResponse) => {
    console.log("nonce", nonce)
    const result = await addRecoveryMethod("zkJWT", { credentialResponse })
    if (result.success) {
      await loadRecoveryServiceInfo() // Refresh info
    }
  }

  const handleRecoverSuccess = async (credentialResponse: CredentialResponse) => {
    const result = await recoverWithJWT(credentialResponse, nonce)
    if (result.success && result.masterKey) {
      setRecoveredMasterKey(result.masterKey)
      setRecoveredSalt(result.salt || 1) // Default to 1 if no salt provided
    }
  }

  const handleClearData = async () => {
    if (confirm("Are you sure you want to clear all recovery data? This is for testing only.")) {
      await clearRecoveryData()
      await loadRecoveryServiceInfo()
    }
  }

  const handleAddZKPassportRecovery = async () => {
    const rawProofs = getRawProofs()
    if (!rawProofs || rawProofs.length === 0 || !verificationStatus.verified) {
      console.error("ZKPassport not verified or no proof data available")
      return
    }

    try {
      const result = await addRecoveryMethod("zkPassport", {
        contractProofData: { proofs: rawProofs }, // Use raw proofs for backend verification
        zkID: verificationStatus.zkID,
      })
      if (result.success) {
        await loadRecoveryServiceInfo() // Refresh info
        setShowZKPassportQR(false) // Hide QR after successful setup
      }
    } catch (error) {
      console.error("Failed to add ZKPassport recovery:", error)
    }
  }

  const handleZKPassportRecovery = async () => {
    const { firstName, lastName, dob } = recoveryForm

    if (!firstName || !lastName || !dob) {
      console.error("All passport fields are required")
      return
    }

    const result = await recoverWithZKPassport(firstName, lastName, dob)
    if (result.success && result.masterKey) {
      setRecoveredMasterKey(result.masterKey)
      setRecoveredSalt(result.salt || 1) // Default to 1 if no salt provided
    }
  }

  const initializeZKPassport = async () => {
    resetZKPassportError()
    await initZKPassport()
  }

  const handleWebAuthnRecovery = async () => {
    if (!recoveredMasterKey) return

    setIsImportingAccount(true)
    setImportStatus("")
    setAccountImported(false)

    try {
      // Use the seamless WebAuthn recovery function
      const accountAddress = await recoverAccountWithWebAuthn(
        recoveredMasterKey,
        recoveredSalt || 1,
        (status: string) => {
          setImportStatus(status)
        },
      )

      if (accountAddress) {
        setAccountImported(true)
        setImportStatus(
          "Account recovered successfully with WebAuthn! Same account address maintained.",
        )
        setRecoveredMasterKey(null)
        setRecoveredSalt(null)
      }
    } catch (error) {
      console.error("Failed to recover account with WebAuthn:", error)
      setImportStatus(
        `Failed to recover account: ${error instanceof Error ? error.message : "Unknown error"}`,
      )
    } finally {
      setIsImportingAccount(false)
    }
  }

  return (
    <div className="p-6 w-full h-full">
      <div className="flex items-center justify-between mb-2">
        <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200">
          Account Recovery
        </h1>
        <div className="flex items-center gap-2">
          {isConnected ? (
            <div className="flex items-center gap-2 text-green-600 dark:text-green-400">
              <Wifi className="w-4 h-4" />
              <span className="text-sm">Bridge Connected</span>
            </div>
          ) : isConnecting ? (
            <div className="flex items-center gap-2 text-yellow-600 dark:text-yellow-400">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span className="text-sm">Connecting...</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
              <WifiOff className="w-4 h-4" />
              <span className="text-sm">Bridge Disconnected</span>
              <button
                onClick={() => connectToBridge()}
                disabled={isConnecting}
                className="ml-2 px-2 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700 disabled:bg-gray-400"
              >
                Reconnect
              </button>
            </div>
          )}
        </div>
      </div>
      <p className="text-gray-600 dark:text-gray-400 mb-8">
        Secure your account with recovery methods and recover your account if needed via Obsidion
        Bridge
      </p>

      {/* Tab Navigation */}
      <div className="mb-8">
        <div className="border-b border-gray-200 dark:border-gray-700">
          <nav className="-mb-px flex space-x-8">
            <button
              onClick={() => setActiveTab("setup")}
              className={`whitespace-nowrap py-2 px-1 border-b-2 font-medium text-sm ${
                activeTab === "setup"
                  ? "border-purple-500 text-purple-600 dark:border-blue-500 dark:text-blue-500"
                  : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-300"
              }`}
            >
              <Shield className="inline w-4 h-4 mr-2" />
              Setup Recovery
            </button>
            <button
              onClick={() => setActiveTab("recover")}
              className={`whitespace-nowrap py-2 px-1 border-b-2 font-medium text-sm ${
                activeTab === "recover"
                  ? "border-purple-500 text-purple-600 dark:border-blue-500 dark:text-blue-500"
                  : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-300"
              }`}
            >
              <KeyRound className="inline w-4 h-4 mr-2" />
              Recover Account
            </button>
          </nav>
        </div>
      </div>

      {/* Setup Recovery Tab */}
      {activeTab === "setup" && (
        <div className="grid grid-cols-1 gap-8">
          {/* Add Recovery Method Section */}
          <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
            <div className="border-b border-gray-200 dark:border-gray-700 p-6 flex items-center gap-3">
              <div className="bg-purple-100 dark:bg-blue-900/40 p-2 rounded-lg">
                <Shield className="w-5 h-5 text-purple-600 dark:text-blue-400" />
              </div>
              <div>
                <h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
                  Add Recovery Method
                </h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {kernelAccount
                    ? "Add email-based recovery for your account"
                    : "Please connect your account first to add recovery methods"}
                </p>
              </div>
            </div>

            <div className="p-6">
              {kernelAccount ? (
                <div className="space-y-6">
                  {/* Current Account Info */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Current Account
                    </label>
                    <input
                      type="text"
                      value={kernelAccount.getAddress().toString()}
                      readOnly
                      className="w-full p-3 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-gray-800 dark:text-gray-200"
                    />
                  </div>

                  {/* Recovery Method Selection */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-4">
                      Choose Recovery Method
                    </label>
                    <div className="flex gap-4 mb-6">
                      <button
                        onClick={() => setSetupMethod("google")}
                        className={`flex-1 p-3 rounded-lg border-2 transition-all ${
                          setupMethod === "google"
                            ? "border-purple-500 bg-purple-50 dark:border-blue-500 dark:bg-blue-900/20"
                            : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <Mail className="w-5 h-5" />
                          <span className="font-medium">Google Email</span>
                        </div>
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                          Use your Google account
                        </p>
                      </button>
                      <button
                        onClick={() => setSetupMethod("zkpassport")}
                        className={`flex-1 p-3 rounded-lg border-2 transition-all ${
                          setupMethod === "zkpassport"
                            ? "border-purple-500 bg-purple-50 dark:border-blue-500 dark:bg-blue-900/20"
                            : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <Shield className="w-5 h-5" />
                          <span className="font-medium">ZKPassport</span>
                        </div>
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                          Use your passport identity
                        </p>
                      </button>
                    </div>
                  </div>

                  {/* Google Recovery Setup */}
                  {setupMethod === "google" && (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-4">
                        Add Email Recovery
                      </label>
                      <div className="flex flex-col items-center gap-4">
                        <p className="text-sm text-gray-600 dark:text-gray-400 text-center">
                          Sign in with Google to associate your email address with this account for
                          recovery purposes.
                        </p>
                        {nonce ? (
                          <GoogleSignInButton
                            nonce={nonce}
                            onSuccess={handleAddRecoverySuccess}
                            buttonId="google-signin-button-setup"
                          />
                        ) : (
                          <div className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Preparing authentication...</span>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* ZKPassport Recovery Setup */}
                  {setupMethod === "zkpassport" && (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-4">
                        Add ZKPassport Recovery
                      </label>
                      <div className="space-y-4">
                        <p className="text-sm text-gray-600 dark:text-gray-400 text-center">
                          Verify your identity with ZKPassport to set up recovery using your
                          passport data.
                        </p>

                        {/* ZKPassport QR Code Section */}
                        <div className="flex flex-col items-center gap-4">
                          <div className="flex gap-2">
                            <button
                              onClick={() => setShowZKPassportQR(!showZKPassportQR)}
                              className="px-4 py-2 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors"
                            >
                              {showZKPassportQR ? "Hide QR Code" : "Show QR Code"}
                            </button>
                            <button
                              onClick={initializeZKPassport}
                              className="px-4 py-2 bg-gray-600 text-white rounded-md hover:bg-gray-700 transition-colors"
                            >
                              Reset Verification
                            </button>
                          </div>

                          {showZKPassportQR && verificationUrl && (
                            <div className="flex flex-col items-center p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
                              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4 text-center">
                                Scan this QR code with your ZKPassport app
                              </p>
                              <div className="bg-white p-4 rounded-lg">
                                <QRCodeSVG value={verificationUrl} size={200} />
                              </div>
                              {verificationStatus.completed && verificationStatus.verified && (
                                <p className="mt-4 text-sm text-green-500 dark:text-green-400">
                                  ✓ Verification successful!
                                </p>
                              )}
                            </div>
                          )}

                          {/* Add to Recovery Button */}
                          {verificationStatus.verified && contractProofData && (
                            <button
                              onClick={handleAddZKPassportRecovery}
                              className="px-6 py-2 bg-green-600 text-white rounded-md hover:bg-green-700 transition-colors"
                            >
                              Add ZKPassport Recovery
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Status Messages */}
                  {isProcessing && (
                    <div className="flex items-center gap-2 text-blue-600 dark:text-blue-400">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Processing recovery method...</span>
                    </div>
                  )}

                  {error && (
                    <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
                      <AlertCircle className="w-4 h-4" />
                      <span>{error}</span>
                    </div>
                  )}

                  {success && (
                    <div className="flex items-center gap-2 text-green-600 dark:text-green-400">
                      <CheckCircle className="w-4 h-4" />
                      <span>{success}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center py-8">
                  <User className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                  <p className="text-gray-500 dark:text-gray-400">
                    Please connect your account to add recovery methods
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Recovery Service Info */}
          <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
            <div className="border-b border-gray-200 dark:border-gray-700 p-6 flex items-center gap-3">
              <div className="bg-green-100 dark:bg-green-900/40 p-2 rounded-lg">
                <Shield className="w-5 h-5 text-green-600 dark:text-green-400" />
              </div>
              <div>
                <h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
                  Recovery Service Status
                </h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  TEE-secured recovery service information
                </p>
              </div>
            </div>

            <div className="p-6">
              {isLoadingInfo ? (
                <div className="flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading service info...</span>
                </div>
              ) : !isConnected ? (
                <div className="text-center py-4">
                  <p className="text-gray-500 dark:text-gray-400 mb-3">
                    Connect to recovery service to view information
                  </p>
                  <button
                    onClick={() => connectToBridge()}
                    disabled={isConnecting}
                    className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors text-sm"
                  >
                    {isConnecting ? "Connecting..." : "Connect to Recovery Service"}
                  </button>
                </div>
              ) : recoveryServiceInfo ? (
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      TEE ID
                    </label>
                    <p className="text-sm text-gray-600 dark:text-gray-400 font-mono">
                      {recoveryServiceInfo.teeId}
                    </p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Registered Accounts
                    </label>
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                      {recoveryServiceInfo.accounts || 0} accounts have recovery methods
                    </p>
                  </div>
                  {/* Development only - connection string input and clear data button */}
                  {import.meta.env.DEV && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                          Custom Bridge Connection String (Dev Only)
                        </label>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={customConnectionString}
                            onChange={(e) => setCustomConnectionString(e.target.value)}
                            placeholder="obsidion:...?d=recovery-service"
                            className="flex-1 p-2 text-xs bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded text-gray-800 dark:text-gray-200"
                          />
                          <button
                            onClick={() => {
                              if (customConnectionString.trim()) {
                                disconnectFromBridge()
                                connectToBridge(customConnectionString.trim())
                              }
                            }}
                            disabled={!customConnectionString.trim()}
                            className="px-3 py-2 bg-blue-600 text-white text-xs rounded hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
                          >
                            Connect
                          </button>
                        </div>
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                          Leave empty to use default connection string
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <button
                          onClick={handleClearData}
                          className="px-4 py-2 bg-red-600 text-white rounded-md hover:bg-red-700 transition-colors text-sm"
                        >
                          Clear All Data (Dev Only)
                        </button>
                        <button
                          onClick={clearAllRecoveryConnections}
                          className="px-4 py-2 bg-orange-600 text-white rounded-md hover:bg-orange-700 transition-colors text-sm"
                        >
                          Clear Connections (Dev Only)
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center py-4">
                  <p className="text-red-600 dark:text-red-400">
                    Failed to load service information
                  </p>
                  <button
                    onClick={clearAllRecoveryConnections}
                    className="px-4 py-2 bg-orange-600 text-white rounded-md hover:bg-orange-700 transition-colors text-sm"
                  >
                    Clear Connections (Dev Only)
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Recover Account Tab */}
      {activeTab === "recover" && (
        <div className="grid grid-cols-1 gap-8">
          <div className="bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
            <div className="border-b border-gray-200 dark:border-gray-700 p-6 flex items-center gap-3">
              <div className="bg-orange-100 dark:bg-orange-900/40 p-2 rounded-lg">
                <KeyRound className="w-5 h-5 text-orange-600 dark:text-orange-400" />
              </div>
              <div>
                <h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200">
                  Recover Your Account
                </h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Use your Google account to recover your master key
                </p>
              </div>
            </div>

            <div className="p-6">
              <div className="space-y-6">
                <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-4">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 text-yellow-600 dark:text-yellow-400 flex-shrink-0 mt-0.5" />
                    <div>
                      <h3 className="text-sm font-medium text-yellow-800 dark:text-yellow-200">
                        Important Notice
                      </h3>
                      <p className="text-sm text-yellow-700 dark:text-yellow-300 mt-1">
                        Only use this if you've lost access to your account. Make sure you're using
                        the same Google account that you used to set up recovery.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Recovery Method Selection */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-4">
                    Choose Recovery Method
                  </label>
                  <div className="flex gap-4 mb-6">
                    <button
                      onClick={() => setRecoverMethod("google")}
                      className={`flex-1 p-3 rounded-lg border-2 transition-all ${
                        recoverMethod === "google"
                          ? "border-orange-500 bg-orange-50 dark:border-orange-500 dark:bg-orange-900/20"
                          : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <Mail className="w-5 h-5" />
                        <span className="font-medium">Google Email</span>
                      </div>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                        Recover with Google account
                      </p>
                    </button>
                    <button
                      onClick={() => setRecoverMethod("zkpassport")}
                      className={`flex-1 p-3 rounded-lg border-2 transition-all ${
                        recoverMethod === "zkpassport"
                          ? "border-orange-500 bg-orange-50 dark:border-orange-500 dark:bg-orange-900/20"
                          : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <Shield className="w-5 h-5" />
                        <span className="font-medium">ZKPassport</span>
                      </div>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                        Recover with passport data
                      </p>
                    </button>
                  </div>
                </div>

                {/* Google Recovery */}
                {recoverMethod === "google" && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-4">
                      Recover with Google Account
                    </label>
                    <div className="flex flex-col items-center gap-4">
                      <p className="text-sm text-gray-600 dark:text-gray-400 text-center">
                        Sign in with the Google account you used to set up recovery for your Aztec
                        account.
                      </p>
                      {nonce ? (
                        <GoogleSignInButton
                          nonce={nonce}
                          onSuccess={handleRecoverSuccess}
                          buttonId="google-signin-button-recovery"
                        />
                      ) : (
                        <div className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Preparing recovery...</span>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* ZKPassport Recovery */}
                {recoverMethod === "zkpassport" && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-4">
                      Recover with ZKPassport
                    </label>
                    <div className="space-y-4">
                      <p className="text-sm text-gray-600 dark:text-gray-400 text-center">
                        Enter the passport information you used when setting up ZKPassport recovery.
                      </p>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                            First Name
                          </label>
                          <input
                            type="text"
                            value={recoveryForm.firstName}
                            onChange={(e) =>
                              setRecoveryForm({ ...recoveryForm, firstName: e.target.value })
                            }
                            className="w-full p-3 border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-200"
                            placeholder="Enter first name from passport"
                          />
                        </div>
                        <div>
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                            Last Name
                          </label>
                          <input
                            type="text"
                            value={recoveryForm.lastName}
                            onChange={(e) =>
                              setRecoveryForm({ ...recoveryForm, lastName: e.target.value })
                            }
                            className="w-full p-3 border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-200"
                            placeholder="Enter last name from passport"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                          Date of Birth
                        </label>
                        <input
                          type="date"
                          value={recoveryForm.dob}
                          onChange={(e) =>
                            setRecoveryForm({ ...recoveryForm, dob: e.target.value })
                          }
                          className="w-full p-3 border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-200"
                        />
                      </div>

                      <button
                        onClick={handleZKPassportRecovery}
                        disabled={
                          !recoveryForm.firstName || !recoveryForm.lastName || !recoveryForm.dob
                        }
                        className="w-full px-4 py-3 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors font-medium"
                      >
                        Recover with ZKPassport
                      </button>
                    </div>
                  </div>
                )}

                {/* Status Messages */}
                {isProcessing && (
                  <div className="flex items-center gap-2 text-blue-600 dark:text-blue-400">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Recovering account...</span>
                  </div>
                )}

                {error && (
                  <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
                    <AlertCircle className="w-4 h-4" />
                    <span>{error}</span>
                  </div>
                )}

                {success && (
                  <div className="flex items-center gap-2 text-green-600 dark:text-green-400">
                    <CheckCircle className="w-4 h-4" />
                    <span>{success}</span>
                  </div>
                )}

                {/* Recovered Master Key */}
                {recoveredMasterKey && (
                  <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-4">
                    <h3 className="text-sm font-medium text-green-800 dark:text-green-200 mb-2">
                      Account Recovered Successfully!
                    </h3>

                    {/* WebAuthn Recovery Notice */}
                    <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-3 mb-4">
                      <div className="flex items-start gap-2">
                        <CheckCircle className="w-4 h-4 text-green-600 dark:text-green-400 flex-shrink-0 mt-0.5" />
                        <div>
                          <p className="text-xs text-green-700 dark:text-green-300">
                            <strong>WebAuthn Recovery:</strong> Your account will be recovered with
                            your existing WebAuthn credential. If you're on a different device,
                            you'll be prompted to use cross-device WebAuthn authentication.
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-4">
                      <div>
                        <label className="block text-sm font-medium text-green-700 dark:text-green-300 mb-2">
                          Master Key
                        </label>
                        <textarea
                          value={recoveredMasterKey}
                          readOnly
                          className="w-full p-3 bg-white dark:bg-gray-800 border border-green-300 dark:border-green-600 rounded-lg text-sm font-mono text-gray-800 dark:text-gray-200 resize-none"
                          rows={3}
                        />
                        <p className="text-xs text-green-600 dark:text-green-400 mt-2">
                          Save this master key securely. You can use it to restore your account.
                        </p>
                      </div>

                      {/* Import Account Options */}
                      <div className="flex flex-col gap-3">
                        <div className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                          Recover your account:
                        </div>

                        {/* WebAuthn Recovery (Only Option) */}
                        <button
                          onClick={handleWebAuthnRecovery}
                          disabled={isImportingAccount || accountImported}
                          className="flex items-center justify-center gap-2 px-4 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors font-medium"
                        >
                          {isImportingAccount ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              Recovering Account...
                            </>
                          ) : accountImported ? (
                            <>
                              <CheckCircle className="w-4 h-4" />
                              Account Recovered
                            </>
                          ) : (
                            <>
                              <Shield className="w-4 h-4" />
                              Recover with WebAuthn
                            </>
                          )}
                        </button>
                        <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-3 -mt-2">
                          <div className="flex items-start gap-2">
                            <Shield className="w-4 h-4 text-blue-600 dark:text-blue-400 flex-shrink-0 mt-0.5" />
                            <div>
                              <p className="text-xs text-blue-700 dark:text-blue-300">
                                <strong>Simple Recovery:</strong> Recovers your existing WebAuthn
                                credential and restores your account with the same address. Works on
                                the same device or via cross-device WebAuthn recovery.
                              </p>
                            </div>
                          </div>
                        </div>

                        {/* Import Status */}
                        {importStatus && (
                          <div
                            className={`text-sm p-3 rounded-lg ${
                              accountImported
                                ? "bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300"
                                : isImportingAccount
                                ? "bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300"
                                : "bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300"
                            }`}
                          >
                            {importStatus}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
