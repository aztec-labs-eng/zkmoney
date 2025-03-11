import { useState, useEffect, useRef } from "react"
import { ProofResult, QueryResult, QueryResultErrors, ZKPassport } from "@zkpassport/sdk"
import { QRCodeSVG } from "qrcode.react"
import { ScopedNullifier } from "@aztec/circuits.js"
import { formatProofsForContract } from "src/utils/zkPassport/helpers"

export function ZKPassportVerification() {
  const [showQRCode, setShowQRCode] = useState(false)
  const [verificationStatus, setVerificationStatus] = useState<{
    verified: boolean;
    nationality?: string;
    completed: boolean;
  }>({ verified: false, completed: false })
  const [verificationUrl, setVerificationUrl] = useState<string>("")
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  
  // Use refs to store proofs to avoid state update issues
  const proofsRef = useRef<ProofResult[]>([])

  useEffect(() => {
    const initZKPassport = async () => {
      try {
        setIsLoading(true)
        const siteUrl = "localhost"
        const zkPassport = new ZKPassport(siteUrl)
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
            
            setVerificationStatus({
              verified,
              nationality: result.nationality?.disclose?.result as string | undefined,
              completed: true
            })
            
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
                    
                    console.log("Formatted proof data for contract:", contractProofData);
                    
                    // Here you would call your contract with this data
                    // Example:
                    // const tx = await identityRegistryContract.add_zkID(
                    //   contractProofData.circuit_registry_root,
                    //   contractProofData.certificate_registry_root,
                    //   contractProofData.current_date,
                    //   contractProofData.dg1_mask,
                    //   contractProofData.dg1_reveal,
                    //   contractProofData.service_scope,
                    //   contractProofData.service_subscope,
                    //   contractProofData.scoped_nullifier,
                    //   contractProofData.proof_a,
                    //   contractProofData.proof_b,
                    //   contractProofData.proof_c,
                    //   contractProofData.proof_d
                    // )
                    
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

  const getCurrentDateString = () => {
    const currentDate = new Date()
    const year = currentDate.getFullYear()
    const month = String(currentDate.getMonth() + 1).padStart(2, '0')
    const day = String(currentDate.getDate()).padStart(2, '0')
    return `${year}${month}${day}`
  }

  if (isLoading) {
    return (
      <div className="px-4 flex flex-col mb-6">
        <div className="flex justify-between items-start mb-4">
          <div className="flex flex-col">
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Add zkPassport</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Loading verification...
            </p>
          </div>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="px-4 flex flex-col mb-6">
        <div className="flex justify-between items-start mb-4">
          <div className="flex flex-col">
            <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Add zkPassport</h3>
            <p className="text-sm text-red-500 dark:text-red-400">
              {error}
            </p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="px-4 flex flex-col mb-6">
      <div className="flex justify-between items-start mb-4">
        <div className="flex flex-col">
          <h3 className="text-xl font-semibold text-gray-800 dark:text-gray-200">Add zkPassport</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Add proof of identity through zkPassport</p>
          
          {verificationStatus.completed && (
            <div className={`mt-2 text-sm ${verificationStatus.verified ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
              {verificationStatus.verified 
                ? `✓ Verified${verificationStatus.nationality ? ` - Nationality: ${verificationStatus.nationality}` : ''}` 
                : '✗ Verification failed'}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowQRCode(!showQRCode)}
            className="px-3 py-1 text-sm bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-md hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
          >
            {showQRCode ? "Hide QR" : "Show QR"}
          </button>
          <a 
            href={verificationUrl} 
            target="_blank" 
            rel="noopener noreferrer"
            className="px-4 py-2 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900"
          >
            Verify Identity
          </a>
        </div>
      </div>
      
      {showQRCode && (
        <div className="flex flex-col items-center mt-4 p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
            Scan this QR code with your mobile device to verify your identity
          </p>
          <div className="bg-white p-4 rounded-lg">
            <QRCodeSVG value={verificationUrl} size={200} />
          </div>
        </div>
      )}
    </div>
  )
} 