import { useState, useEffect, useRef } from "react"
import { ProofResult, QueryResult, QueryResultErrors, ZKPassport } from "@zkpassport/sdk"
import { QRCodeSVG } from "qrcode.react"
import { 
  formatProofsForContract, 
} from "src/utils/zkPassport/helpersNEW"
import { useIdentityRegistry } from "src/hooks/useIdentityRegistry"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { getPaymentOptions } from "src/utils/paymentOptions"
import { AddressStorage } from "src/backend"
import { ChevronDown, RefreshCw, Shield, Trash2 } from "lucide-react"
import { QrCode, X } from "lucide-react"
import { Check } from "lucide-react"
import { sendEmptyTxs } from "@obsidion/kernel/dist/src/kernel/utils"


interface ContractProofData {
  vkeys: {
    vkey_a: bigint[];
    vkey_b: bigint[];
    vkey_c: bigint[];
    vkey_d: bigint[];
  };
  proofs: {
      proof_a: bigint[];
      proof_b: bigint[];
      proof_c: bigint[];
      proof_d: bigint[];
  };
  public_inputs: {
      input_a: bigint[];
      input_b: bigint[];
      input_c: bigint[];
      input_d: bigint[];
    };
}


export function ZKPassportVerification() {
  const { kernelAccount } = useAccountContext()
  const [showQRCode, setShowQRCode] = useState(false)
  const [verificationStatus, setVerificationStatus] = useState<{
    verified: boolean;
    zkID: bigint;
    completed: boolean;
  }>({ verified: false, zkID: BigInt(0), completed: false })
  const [verificationUrl, setVerificationUrl] = useState<string>("")
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [contractProofData, setContractProofData] = useState<ContractProofData | null>(null)
  const { identityRegistryService } = useIdentityRegistry()
  const [zkIDAdded, setZkIDAdded] = useState(false)
  const [showRemoveOptions, setShowRemoveOptions] = useState(false)
  const [isRemovingZkID, setIsRemovingZkID] = useState(false)
  const [isAddingZkID, setIsAddingZkID] = useState(false)
  const { pxe } = useNetworkContext()
  const [removalSuccess, setRemovalSuccess] = useState(false)
  const [showTestingSection, setShowTestingSection] = useState(false)
  const [testInput, setTestInput] = useState("")
  const [testResult, setTestResult] = useState<{ type: string; result: string | null }>({ type: "", result: null })
  const [isTestingLoading, setIsTestingLoading] = useState(false)


  // Use refs to store proofs to avoid state update issues
  const proofsRef = useRef<ProofResult[]>([])

  useEffect(() => {
    const initZKPassport = async () => {
      try {
        setIsLoading(true)
        // const siteUrl = "localhost"
        const zkPassport = new ZKPassport()
        const serviceScope = "obsidion-wallet-personhood"

        const queryBuilder = await zkPassport.request({
          name: "Obsidion Wallet",
          logo: "http://localhost:5173/wallet-logo.png",
          purpose: "Prove your personhood",
          scope: serviceScope

        })

        const {
          url,
          requestId,
          onRequestReceived,
          onGeneratingProof,
          onProofGenerated,
          onResult,
          onReject,
          onError,
        } = queryBuilder
          .done()

        setVerificationUrl(url)

        onRequestReceived(() => {
          console.log("Request received")
        })

        onGeneratingProof(() => {
          console.log("Generating proof")
        })

        onProofGenerated((proofResult: ProofResult) => {
          console.log("Proof generated", proofResult.proof)
          console.log("Verification key hash", proofResult.vkeyHash)
          console.log("Version", proofResult.version)
          console.log("Name", proofResult.name)
          
          // Store the complete proof in the ref
          if (proofResult.name && proofResult.vkeyHash) {
            // Add to proofs array, replacing any existing proof with the same name
            proofsRef.current = [
              ...proofsRef.current.filter(p => p.name !== proofResult.name), 
              proofResult
            ]
            
            console.log("Updated proofs ref:", proofsRef.current)
          }
        })

        onResult(
          async ({
            uniqueIdentifier,
            verified,
            result,
            queryResultErrors,
          }: {
            uniqueIdentifier?: string
            verified: boolean
            result: QueryResult
            queryResultErrors?: QueryResultErrors
          }) => {
            console.log("proofs are valid", verified)
            console.log("unique identifier", uniqueIdentifier)
            
            // Set verification status
            setVerificationStatus({
              verified,
              zkID: BigInt(uniqueIdentifier ?? "0"),
              completed: true
            })
            
            // Auto close QR code after successful verification
            if (verified) {
              console.log("Verification successful, closing QR code");
              setTimeout(() => setShowQRCode(false), 1000);
            }
            
            // Use the proofs from our ref
            const proofs = proofsRef.current
            
            console.log("Collected proofs:", proofs)
            console.log("Verification status:", verified)
            console.log("Proofs length:", proofs.length)
            console.log("Proof vkeyHashes:", proofs.map(p => p.vkeyHash))

            if(verified && proofs && proofs.length > 0) {
                try {
                    console.log("Attempting to format proofs for contract with", proofs.length, "proofs");
                    
                    // Log each proof before formatting
                    proofs.forEach((proof, index) => {
                        console.log(`Proof ${index + 1}:`, {
                            name: proof.name,
                            vkeyHash: proof.vkeyHash,
                            version: proof.version,
                            proofType: typeof proof.proof,
                            proofLength: typeof proof.proof === 'string' ? proof.proof.length : 'unknown'
                        });
                    });
                    
                    // Format proofs for the smart contract
                    const contractProofData = await formatProofsForContract(proofs);
                    if(contractProofData) {
                      setContractProofData(contractProofData)
                      console.log("Formatted proof data for contract:", contractProofData);
                    }
                    
                } catch (error) {
                    console.error("Error formatting proofs for contract:", error);
                    // Log more details about the error
                    if (error instanceof Error) {
                        console.error("Error message:", error.message);
                        console.error("Error stack:", error.stack);
                    }
                }
            }
          },
        )

        onError((err) => {
          console.error("ZKPassport error:", err)
          setError("Failed to initialize ZKPassport verification")
        })

        setIsLoading(false)
      } catch (err) {
        console.error("Error initializing ZKPassport:", err)
        setError("Failed to initialize ZKPassport verification")
        setIsLoading(false)
      }
    }

    initZKPassport()
  }, [])

  // Check if the user already has a zkID when component loads
  useEffect(() => {
    checkExistingZkID();
  }, [identityRegistryService, kernelAccount, pxe])

  // Add an effect to automatically close QR code when verification is successful
  useEffect(() => {
    // Only run this effect when verification status changes
    if (verificationStatus.verified && verificationStatus.completed) {
      console.log("Verification successful, current QR code state:", showQRCode);
      
      // Close QR code on successful verification
      if (showQRCode) {
        console.log("Auto-closing QR code after successful verification");
        setTimeout(() => {
          setShowQRCode(false);
        }, 500); // Small delay to ensure state updates properly
      }
    }
  }, [verificationStatus.verified, verificationStatus.completed]);
  
  // Function to check if user has a zkID
  const checkExistingZkID = async () => {
    try {
      if (!identityRegistryService || !kernelAccount || !pxe) return
      
      // Check if the Identity Registry is initialized
      const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
      if (!identityRegistryAddress) return

      // Check if the current account has a zkID
      const zkID = await identityRegistryService.get_zkID_from_address(kernelAccount)
      
      // If zkID exists (not zero), set zkIDAdded to true
      if (zkID && zkID.toString() !== "0") {
        console.log("Found existing zkID for current account:", zkID.toString())
        setZkIDAdded(true)
      } else {
        console.log("No zkID found for current account")
        setZkIDAdded(false)
      }
    } catch (error) {
      console.error("Error checking existing zkID:", error)
    }
  }
  
  // Function to handle refresh button click
  const handleRefresh = async () => {
    setError(null);
    await checkExistingZkID();
  }

  const getCurrentDateString = () => {
    const currentDate = new Date()
    const year = currentDate.getFullYear()
    const month = String(currentDate.getMonth() + 1).padStart(2, '0')
    const day = String(currentDate.getDate()).padStart(2, '0')
    return `${year}${month}${day}`
  }

  const addZkIDtoRegistry = async () => {
    try {
      setIsAddingZkID(true)
      if (!identityRegistryService || !contractProofData || !kernelAccount || !pxe) {
        console.error("Identity registry service or contract proof data not found")
        setError(
          "Missing required data: " +
            (!identityRegistryService ? "Identity registry service not found. " : "") +
            (!contractProofData ? "Contract proof data not found. " : "") +
            (!kernelAccount ? "Kernel account not found. " : "") +
            (!pxe ? "PXE not found. " : ""),
        )
        setIsAddingZkID(false)
        return
      }

      // Verify that the Identity Registry address exists
      const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
      if (!identityRegistryAddress) {
        console.error("Identity registry address not found in storage")
        setError("Identity registry not deployed yet. Please reload the application to initialize it.")
        setIsAddingZkID(false)
        return
      }

      console.log("Using Identity Registry at address:", identityRegistryAddress.toString())
      const paymentOptions = await getPaymentOptions(pxe)

      const addZKID = await identityRegistryService.add_zkID(
        kernelAccount,
        contractProofData,
        verificationStatus.zkID,
        paymentOptions,
      )
      console.log("ZKID added to registry:", addZKID)

    await sendEmptyTxs(kernelAccount, 3)


      if (addZKID) {
        setZkIDAdded(true)
        setError(null) // Clear any previous errors
      }
      setIsAddingZkID(false)
    } catch (error) {
      console.error("Error adding zkID to registry:", error)
      // Provide more specific error messages
      if (error instanceof Error) {
        if (error.message.includes("Identity registry address not found")) {
          setError("Identity registry not initialized. Please reload the application.")
        } else {
          setError(`Failed to add zkID: ${error.message}`)
        }
      } else {
        setError("An unknown error occurred while adding zkID to registry")
      }
      setIsAddingZkID(false)
    }
  }

   // Replace the removeZkIDWithAddress function with this improved version
   const removeZkIDWithAddress = async () => {
    try {
      setIsRemovingZkID(true)
      setRemovalSuccess(false)

      if (!identityRegistryService || !kernelAccount || !pxe) {
        console.error("Identity registry service not found")
        setError("Missing required data for removal")
        setIsRemovingZkID(false)
        return
      }

      // Verify that the Identity Registry address exists
      const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
      if (!identityRegistryAddress) {
        console.error("Identity registry address not found in storage")
        setError("Identity registry not deployed yet. Please reload the application to initialize it.")
        setIsRemovingZkID(false)
        return
      }

      console.log("Using Identity Registry at address:", identityRegistryAddress.toString())
      const paymentOptions = await getPaymentOptions(pxe)

      // Call the actual removal function (this would be your actual implementation)

      const removeZKID = await identityRegistryService.remove_zkID_with_address(kernelAccount, paymentOptions)
      console.log("ZKID removed from registry:", removeZKID)

      // removeZKID is void so we don't need to check its value
      if(removeZKID) {
      setZkIDAdded(false)
      setRemovalSuccess(true)
      setShowRemoveOptions(false)
      setError(null) // Clear any previous errors
      

      // Reset removal success message after 5 seconds
      setTimeout(() => {
        setRemovalSuccess(false)
      }, 5000)
      }
      setIsRemovingZkID(false)
    } catch (error) {
      console.error("Error removing zkID with address:", error)
      if (error instanceof Error) {
        setError(`Failed to remove zkID: ${error.message}`)
      } else {
        setError("An unknown error occurred while removing zkID")
      }
      setIsRemovingZkID(false)
    }
  }

  // Replace the removeZkIDWithProof function with this improved version
  const removeZkIDWithProof = async () => {
    try {
      setIsRemovingZkID(true)
      setRemovalSuccess(false)

      if (!identityRegistryService || !kernelAccount || !pxe || !contractProofData) {
        // If we don't have proof data yet, just reset verification to get new proof
        setVerificationStatus({ verified: false, zkID: BigInt(0), completed: false })
        setContractProofData(null)
        proofsRef.current = []
        setShowQRCode(true)
        setShowRemoveOptions(false)
        setIsRemovingZkID(false)
        return
      }

      const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
      if (!identityRegistryAddress) {
        console.error("Identity registry address not found in storage")
        setError("Identity registry not deployed yet. Please reload the application to initialize it.")
        setIsRemovingZkID(false)
        return
      }

      console.log("Using Identity Registry at address:", identityRegistryAddress.toString())
      const paymentOptions = await getPaymentOptions(pxe)

      // Call the actual removal function with proof
      const removeZKID = await identityRegistryService.remove_zkID_with_proof(
        kernelAccount,
        contractProofData,
        verificationStatus.zkID,
        paymentOptions,
      )
      console.log("ZKID removed from registry with proof:", removeZKID)

      if (removeZKID) {
        setZkIDAdded(false)
        setRemovalSuccess(true)
        setShowRemoveOptions(false)
        setError(null) // Clear any previous errors

        // Reset verification state
        setVerificationStatus({ verified: false, zkID: BigInt(0), completed: false })
        setContractProofData(null)
        proofsRef.current = []
      }
      setIsRemovingZkID(false)
    } catch (error) {
      console.error("Error removing zkID with proof:", error)
      if (error instanceof Error) {
        setError(`Failed to remove zkID: ${error.message}`)
      } else {
        setError("An unknown error occurred while removing zkID")
      }
      setIsRemovingZkID(false)
    }
  }

  // Add these testing functions
  const checkIsValidZkID = async () => {
    try {
      setIsTestingLoading(true)
      setTestResult({ type: "is_valid_zkID", result: null })

      if (!identityRegistryService || !kernelAccount || !pxe) {
        setError("Identity registry service not found")
        setIsTestingLoading(false)
        return
      }
      // Call the actual function to check if zkID is valid
      const isValid = await identityRegistryService.is_valid_zkID(kernelAccount, verificationStatus.zkID)
      console.log("Is valid zkID:", isValid)

      setTestResult({
        type: "is_valid_zkID",
        result: isValid ? "Valid zkID" : "Invalid zkID",
      })
      setIsTestingLoading(false)
    } catch (error) {
      console.error("Error checking if zkID is valid:", error)
      setTestResult({
        type: "is_valid_zkID",
        result: "Error: " + (error instanceof Error ? error.message : "Unknown error"),
      })
      setIsTestingLoading(false)
    }
  }

  const getAddressFromZkID = async () => {
    try {
      setIsTestingLoading(true)
      setTestResult({ type: "get_address_from_zkID", result: null })

      if (!identityRegistryService || !kernelAccount || !pxe) {
        setError("Identity registry service not found")
        setIsTestingLoading(false)
        return
      }

      // Call the actual function to get address from zkID
      const address = await identityRegistryService.get_address_from_zkID(kernelAccount, verificationStatus.zkID)
      console.log("Address from zkID:", address)

      setTestResult({
        type: "get_address_from_zkID",
        result: address ? address.toString() : "No address found for this zkID",
      })
      setIsTestingLoading(false)
    } catch (error) {
      console.error("Error getting address from zkID:", error)
      setTestResult({
        type: "get_address_from_zkID",
        result: "Error: " + (error instanceof Error ? error.message : "Unknown error"),
      })
      setIsTestingLoading(false)
    }
  }

  const getZkIDFromAddress = async () => {
    try {
      setIsTestingLoading(true)
      setTestResult({ type: "get_zkID_from_address", result: null })

      if (!identityRegistryService || !kernelAccount || !pxe) {
        setError("Identity registry service not found")
        setIsTestingLoading(false)
        return
      }

      // Call the actual function to get zkID from address
      const zkID = await identityRegistryService.get_zkID_from_address(kernelAccount)
      console.log("zkID from address:", zkID)

      setTestResult({
        type: "get_zkID_from_address",
        result: zkID ? zkID.toString() : "No zkID found for this address",
      })
      setIsTestingLoading(false)
    } catch (error) {
      console.error("Error getting zkID from address:", error)
      setTestResult({
        type: "get_zkID_from_address",
        result: "Error: " + (error instanceof Error ? error.message : "Unknown error"),
      })
      setIsTestingLoading(false)
    }
  }

  //add a handle Qr code, if it is open and verified becomes true, then close it
  const handleQrCode = () => {
    if (showQRCode && verificationStatus.verified) {
      setShowQRCode(false)
    }
  }

  if (isLoading) {
    return (
      <div className="border-t border-gray-200 dark:border-gray-700 pt-6 px-4 flex flex-col mb-6">
        <div className="flex justify-between items-start mb-4">
          <div className="flex flex-col">
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">zkPassport Verification</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400">Loading verification...</p>
          </div>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="border-t border-gray-200 dark:border-gray-700 pt-6 px-4 flex flex-col mb-6">
        <div className="flex justify-between items-start mb-4">
          <div className="flex flex-col">
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">zkPassport Verification</h3>
            <p className="text-sm text-red-500 dark:text-red-400">{error}</p>
            <button
              onClick={() => setError(null)}
              className="mt-2 px-4 py-2 bg-purple-500 dark:bg-blue-600 text-white rounded-md hover:bg-purple-600 dark:hover:bg-blue-700 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900"
            >
              Try Again
            </button>
          </div>
        </div>
      </div>
    )
  }

  // Replace the return statement with this updated version that includes the removal success message and testing section
  return (
    <div className="border-t border-gray-200 dark:border-gray-700 pt-6 px-4 flex flex-col mb-6">
      <div className="flex justify-between items-start mb-4">
        <div className="flex flex-col">
          <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">zkPassport Verification</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400">Verify your identity with zkPassport</p>

          {verificationStatus.completed && (
            <div
              className={`mt-2 flex items-center text-sm ${verificationStatus.verified ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}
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
            className="flex items-center gap-2 px-3 py-1 text-sm bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-md hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
          >
            <QrCode className="w-4 h-4" />
            {showQRCode ? "Hide QR" : "Show QR"}
          </button>
          <a
            href={verificationUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 px-4 py-2 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900"
          >
            <Shield className="w-4 h-4" />
            Get the app
          </a>
        </div>
      </div>

      {showQRCode && (
        <div className="flex flex-col items-center mt-4 p-6 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
          <div className="flex items-center justify-between w-full mb-4">
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Scan this QR code with your zkPassport app to verify your identity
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
            <span className="text-green-700 dark:text-green-400 font-medium">zkID Successfully Removed</span>
          </div>
          <p className="text-sm text-green-600 dark:text-green-500 mt-1">
            Your zkID has been successfully removed from the registry.
          </p>
        </div>
      )}

      {/* zkID Management Section */}
      <div className="mt-6">
        {zkIDAdded ? (
          <div className="flex flex-col">
            <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
              <div>
                <div className="flex items-center">
                  <Shield className="w-5 h-5 text-green-500 dark:text-green-400 mr-2" />
                  <span className="text-gray-800 dark:text-gray-200 font-medium">zkID Added to Registry</span>
                </div>
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                  Your zkID has been successfully added to the registry
                </p>
              </div>

              <div className="relative">
                <button
                  onClick={() => setShowRemoveOptions(!showRemoveOptions)}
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
                      Remove zkID
                      <ChevronDown
                        className={`w-4 h-4 transition-transform ${showRemoveOptions ? "rotate-180" : ""}`}
                      />
                    </>
                  )}
                </button>

                {showRemoveOptions && !isRemovingZkID && (
                  <div className="absolute right-0 mt-2 w-64 bg-white dark:bg-gray-800 rounded-lg shadow-lg border border-gray-200 dark:border-gray-700 z-10">
                    <div className="p-2">
                      <button
                        onClick={removeZkIDWithAddress}
                        className="w-full flex items-center gap-2 px-4 py-2 text-left text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-md transition-colors"
                      >
                        Remove with Address
                      </button>
                      <button
                        onClick={removeZkIDWithProof}
                        className="w-full flex items-center gap-2 px-4 py-2 text-left text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-md transition-colors"
                      >
                        Remove with Proof
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : contractProofData && verificationStatus.verified ? (
          <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
            <div>
              <div className="flex items-center">
                <Shield className="w-5 h-5 text-green-500 dark:text-green-400 mr-2" />
                <span className="text-gray-800 dark:text-gray-200 font-medium">Verification Complete</span>
              </div>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                Your identity has been verified. Add your zkID to the registry.
              </p>
            </div>
            <button
              onClick={addZkIDtoRegistry}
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
                  Add zkID to Registry
                </>
              )}
            </button>
          </div>
        ) : (
          <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
            <div className="flex items-center">
              <Shield className="w-5 h-5 text-gray-400 dark:text-gray-500 mr-2" />
              <span className="text-gray-800 dark:text-gray-200 font-medium">Verification Required</span>
            </div>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
              Scan the QR code with your zkPassport app to verify your identity.
            </p>
          </div>
        )}
      </div>

      {/* Testing Section */}
      <div className="mt-6">
        <div className="flex items-center justify-between mb-4">
          <h4 className="text-lg font-medium text-gray-800 dark:text-gray-200">zkID Testing</h4>
          <button
            onClick={() => setShowTestingSection(!showTestingSection)}
            className="flex items-center gap-2 px-3 py-1 text-sm bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-md hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
          >
            {showTestingSection ? "Hide Testing" : "Show Testing"}
          </button>
        </div>

        {showTestingSection && (
          <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
            <div className="mb-4">
              <label htmlFor="test-input" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Enter zkID or Address to Test
              </label>
              <input
                id="test-input"
                type="text"
                value={testInput}
                onChange={(e) => setTestInput(e.target.value)}
                placeholder="Enter zkID or address"
                className="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                onClick={checkIsValidZkID}
                disabled={isTestingLoading || !testInput}
                className="flex items-center gap-2 px-3 py-2 bg-purple-100 dark:bg-blue-900/30 text-purple-700 dark:text-blue-400 rounded-md hover:bg-purple-200 dark:hover:bg-blue-900/50 transition-colors disabled:opacity-50"
              >
                {isTestingLoading && testResult.type === "is_valid_zkID" ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Shield className="w-4 h-4" />
                )}
                Check Valid zkID
              </button>

              <button
                onClick={getAddressFromZkID}
                disabled={isTestingLoading || !testInput}
                className="flex items-center gap-2 px-3 py-2 bg-purple-100 dark:bg-blue-900/30 text-purple-700 dark:text-blue-400 rounded-md hover:bg-purple-200 dark:hover:bg-blue-900/50 transition-colors disabled:opacity-50"
              >
                {isTestingLoading && testResult.type === "get_address_from_zkID" ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Shield className="w-4 h-4" />
                )}
                Get Address from zkID
              </button>

              <button
                onClick={getZkIDFromAddress}
                disabled={isTestingLoading || !testInput}
                className="flex items-center gap-2 px-3 py-2 bg-purple-100 dark:bg-blue-900/30 text-purple-700 dark:text-blue-400 rounded-md hover:bg-purple-200 dark:hover:bg-blue-900/50 transition-colors disabled:opacity-50"
              >
                {isTestingLoading && testResult.type === "get_zkID_from_address" ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Shield className="w-4 h-4" />
                )}
                Get zkID from Address
              </button>
            </div>

            {testResult.result && (
              <div className="mt-4 p-3 bg-gray-50 dark:bg-gray-700/50 rounded-md">
                <h5 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {testResult.type === "is_valid_zkID" && "Validity Check Result:"}
                  {testResult.type === "get_address_from_zkID" && "Address Result:"}
                  {testResult.type === "get_zkID_from_address" && "zkID Result:"}
                </h5>
                <p className="text-sm text-gray-600 dark:text-gray-400 break-all">{testResult.result}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

