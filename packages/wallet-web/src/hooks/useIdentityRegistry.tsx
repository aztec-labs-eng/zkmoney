import { useEffect, useCallback, useRef, useState } from "react"
import { AddressStorage, IdentityStorage, TransactionService } from "src/backend"
import { useNetworkContext, useObsidionDeployerContext } from "src/contexts"
import {
  IdentityRegistryService,
  ZKPassportHelper,
  ContractProofData,
  IdentityTransactionResult,
} from "@obsidion/kernel"
import { ProofResult, QueryResult, QueryResultErrors, ZKPassport } from "@zkpassport/sdk"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { getPaymentOptions } from "src/utils/paymentOptions"
import { KernelAccountWalletWithKey } from "src/backend"

export interface VerificationStatus {
  verified: boolean
  zkID: bigint
  completed: boolean
}

export const useIdentityRegistry = (wait?: boolean) => {
  const { pxe, isPXESynched, aztecNode } = useNetworkContext()
  const { obsidionDeployer } = useObsidionDeployerContext()
  const [identityRegistryService, setIdentityRegistryService] =
    useState<IdentityRegistryService | null>(null)

  // ZKPassport verification states
  const [verificationStatus, setVerificationStatus] = useState<VerificationStatus>({
    verified: false,
    zkID: BigInt(0),
    completed: false,
  })
  const [verificationUrl, setVerificationUrl] = useState<string>("")
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [contractProofData, setContractProofData] = useState<ContractProofData | null>(null)
  const [zkIDAdded, setZkIDAdded] = useState(false)
  const [isAddingZkID, setIsAddingZkID] = useState(false)
  const [isRemovingZkID, setIsRemovingZkID] = useState(false)
  const [removalSuccess, setRemovalSuccess] = useState(false)
  const [queueId, setQueueId] = useState<string | null>(null)

  // Use refs to store proofs to avoid state update issues
  const proofsRef = useRef<ProofResult[]>([])

  useEffect(() => {
    const initIdentityRegistryService = async () => {
      if (!pxe || !isPXESynched || !aztecNode || wait || !obsidionDeployer) return

      try {
        const admin = obsidionDeployer

        if (!admin) return

        const identityRegistryAddress = await ContractService.getInstance().getContractAddress(
          "identityRegistry",
        )
        console.log("identityRegistryAddress: ", identityRegistryAddress)
        let identityRegistryService
        if (!identityRegistryAddress) {
          identityRegistryService = new IdentityRegistryService(admin)
        } else {
          identityRegistryService = new IdentityRegistryService(admin, identityRegistryAddress)
        }

        setIdentityRegistryService(identityRegistryService)
      } catch (error) {
        console.error("Failed to initialize identity registry service", error)
      }
    }
    initIdentityRegistryService()
  }, [pxe, aztecNode, isPXESynched, obsidionDeployer])

  const initZKPassport = useCallback(async () => {
    try {
      setIsLoading(true)
      setError(null)
      // Reset previous state
      proofsRef.current = []
      setContractProofData(null)
      setVerificationStatus({ verified: false, zkID: BigInt(0), completed: false })

      const zkPassport = new ZKPassport()
      const serviceScope = "obsidion-wallet-personhood"

      const queryBuilder = await zkPassport.request({
        name: "Obsidion Wallet",
        logo: window.location.origin + "/wallet-logo.png",
        purpose: "Prove your personhood",
        scope: serviceScope,
      })

      const {
        url,
        requestId,
        onRequestReceived,
        onGeneratingProof,
        onProofGenerated,
        onResult,
        onError,
      } = queryBuilder.done()

      setVerificationUrl(url)

      onRequestReceived(() => {
        console.log("Request received")
        console.log("Request ID:", requestId)
      })

      onGeneratingProof(() => {
        console.log("Generating proof")
      })

      onProofGenerated((proofResult: ProofResult) => {
        // Store the complete proof in the ref
        if (proofResult.name && proofResult.vkeyHash) {
          // Add to proofs array, replacing any existing proof with the same name
          proofsRef.current = [
            ...proofsRef.current.filter((p) => p.name !== proofResult.name),
            proofResult,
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
            completed: true,
          })

          // Use the proofs from our ref
          const proofs = proofsRef.current

          if (verified && proofs && proofs.length > 0) {
            try {
              // Use the helper class to format proofs
              console.log("Formatting proofs for contract")
              console.log("Proofs:", proofs)
              const contractProofData = await ZKPassportHelper.formatProofsForContract(proofs)
              if (contractProofData) {
                setContractProofData(contractProofData)
                console.log("Formatted proof data for contract:", contractProofData)
              }
            } catch (error) {
              console.error("Error formatting proofs for contract:", error)
              // Log more details about the error
              if (error instanceof Error) {
                console.error("Error message:", error.message)
                console.error("Error stack:", error.stack)
              }
            }
          }
        },
      )

      onError((err: any) => {
        console.error("ZKPassport error:", err)
        setError("Failed to initialize ZKPassport verification")
      })

      setIsLoading(false)
    } catch (err) {
      console.error("Error initializing ZKPassport:", err)
      setError("Failed to initialize ZKPassport verification")
      setIsLoading(false)
    }
  }, [])

  const checkExistingZkID = useCallback(
    async (kernelAccount?: KernelAccountWalletWithKey) => {
      try {
        if (!identityRegistryService || !kernelAccount || !pxe) return false

        // First check the cache using IdentityStorage
        const accountAddress = kernelAccount.getAddress().toString()
        const storedIdentity = await IdentityStorage.getIdentity(accountAddress)

        if (storedIdentity) {
          setZkIDAdded(storedIdentity.hasZkID)
          return storedIdentity.hasZkID
        }

        // If not in cache, check contract
        const isValid = await identityRegistryService.checkExistingzkID(kernelAccount)

        // Save result to cache
        IdentityStorage.saveIdentityToCache(accountAddress, isValid)

        // If zkID exists, set zkIDAdded to true
        if (isValid) {
          console.log("Found existing ZKPassport ID for current account:", isValid)
          setZkIDAdded(true)
        } else {
          console.log("No ZKPassport ID found for current account")
          setZkIDAdded(false)
        }

        return isValid
      } catch (error) {
        console.warn("Error checking existing ZKPassport ID:", error)
        return false
      }
    },
    [identityRegistryService, pxe],
  )

  const addZkIDtoRegistry = useCallback(
    async (kernelAccount?: KernelAccountWalletWithKey) => {
      let queueService: TransactionQueueService | undefined
      let newQueueId: string | undefined

      try {
        if (!kernelAccount) return false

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
          return false
        }

        // Initialize queue service
        queueService = TransactionQueueService.getInstance()
        const actionType = "Add ZKID"
        newQueueId = queueService.addToQueue(`${actionType} to Registry`, 180000)
        // Set the queueId in state so component can track it
        setQueueId(newQueueId)

        // Verify that the Identity Registry address exists
        const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
        if (!identityRegistryAddress) {
          console.error("Identity registry address not found in storage")
          setError(
            "Identity registry not deployed yet. Please reload the application to initialize it.",
          )
          setIsAddingZkID(false)
          if (queueService && newQueueId) {
            queueService.updateStatus(
              newQueueId,
              "failed",
              100,
              "Identity registry not deployed yet",
            )
          }
          return false
        }
        const paymentOptions = await getPaymentOptions(pxe)

        const addZKID: IdentityTransactionResult = await identityRegistryService.add_zkID(
          kernelAccount,
          contractProofData,
          verificationStatus.zkID,
          paymentOptions,
        )

        const txHash = (await addZKID.txHash).toString()
        TransactionService.createIdentityRegistryTransaction(
          newQueueId,
          txHash,
          actionType,
          verificationStatus.zkID.toString(),
        )
        queueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)

        const txResult = await addZKID.txPromise
        // Update status to completed
        queueService.updateStatus(newQueueId, "success", 100, undefined, txResult.txHash)

        const completionTime = Date.now()

        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(newQueueId, "success", completionTime)

        if (addZKID) {
          // Update local cache
          const accountAddress = kernelAccount.getAddress().toString()
          IdentityStorage.saveIdentityToCache(accountAddress, true, verificationStatus.zkID)

          setZkIDAdded(true)
          setError(null) // Clear any previous errors
        }

        setIsAddingZkID(false)
        return true
      } catch (error) {
        console.error("Error adding ZKPassport ID to registry:", error)

        // Update queue status if queue service was initialized
        if (queueService && newQueueId) {
          queueService.updateStatus(
            newQueueId,
            "failed",
            100,
            error instanceof Error ? error.message : "Unknown error",
          )
        }

        // Provide more specific error messages
        if (error instanceof Error) {
          if (error.message.includes("Identity registry address not found")) {
            setError("Identity registry not initialized. Please reload the application.")
          } else {
            setError(`Failed to add ZKPassport ID: ${error.message}`)
          }
        } else {
          setError("An unknown error occurred while adding ZKPassport ID to registry")
        }
        setIsAddingZkID(false)
        return false
      }
    },
    [identityRegistryService, pxe, contractProofData, verificationStatus.zkID],
  )

  const removeZkIDWithAddress = useCallback(
    async (kernelAccount?: KernelAccountWalletWithKey) => {
      let queueService: TransactionQueueService | undefined
      let newQueueId: string | undefined

      try {
        if (!kernelAccount) return false

        setIsRemovingZkID(true)
        setRemovalSuccess(false)

        if (!identityRegistryService || !kernelAccount || !pxe) {
          console.error("Identity registry service not found")
          setError("Missing required data for removal")
          setIsRemovingZkID(false)
          return false
        }

        // Initialize queue service
        queueService = TransactionQueueService.getInstance()
        const actionType = "Remove ZKID"
        newQueueId = queueService.addToQueue(`${actionType} from Registry`, 180000)
        // Set the queueId in state
        setQueueId(newQueueId)

        // Verify that the Identity Registry address exists
        const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
        if (!identityRegistryAddress) {
          console.error("Identity registry address not found in storage")
          setError(
            "Identity registry not deployed yet. Please reload the application to initialize it.",
          )
          setIsRemovingZkID(false)
          if (queueService && newQueueId) {
            queueService.updateStatus(
              newQueueId,
              "failed",
              100,
              "Identity registry not deployed yet",
            )
          }
          return false
        }

        console.log("Using Identity Registry at address:", identityRegistryAddress.toString())
        const paymentOptions = await getPaymentOptions(pxe)

        const removeZKID: IdentityTransactionResult =
          await identityRegistryService.remove_zkID_with_address(kernelAccount, paymentOptions)
        console.log("ZKPassport ID removed from registry:", removeZKID)
        const txHash = (await removeZKID.txHash).toString()
        // Create transaction record
        TransactionService.createIdentityRegistryTransaction(
          newQueueId,
          txHash,
          actionType,
          "0", // We don't have a specific zkID when removing by address, using "0" as placeholder
        )
        queueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)
        const txResult = await removeZKID.txPromise

        // Update status to completed
        queueService.updateStatus(newQueueId, "success", 100, undefined, txResult.txHash)

        const completionTime = Date.now()

        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(newQueueId, "success", completionTime)

        if (removeZKID) {
          // Update local cache
          const accountAddress = kernelAccount.getAddress().toString()
          IdentityStorage.clearIdentityCache(accountAddress)

          setZkIDAdded(false)
          setRemovalSuccess(true)
          setError(null) // Clear any previous errors

          // Reset removal success message after 5 seconds
          setTimeout(() => {
            setRemovalSuccess(false)
          }, 5000)
        }
        setIsRemovingZkID(false)
        return true
      } catch (error) {
        console.error("Error removing ZKPassport ID with address:", error)

        // Update queue status if queue service was initialized
        if (queueService && newQueueId) {
          queueService.updateStatus(
            newQueueId,
            "failed",
            100,
            error instanceof Error ? error.message : "Unknown error",
          )
        }

        if (error instanceof Error) {
          setError(`Failed to remove ZKPassport ID: ${error.message}`)
        } else {
          setError("An unknown error occurred while removing ZKPassport ID")
        }
        setIsRemovingZkID(false)
        return false
      }
    },
    [identityRegistryService, pxe],
  )

  const removeZkIDWithProof = useCallback(
    async (kernelAccount?: KernelAccountWalletWithKey) => {
      let queueService: TransactionQueueService | undefined
      let newQueueId: string | undefined

      try {
        if (!kernelAccount) return false

        setIsRemovingZkID(true)
        setRemovalSuccess(false)

        if (!identityRegistryService || !kernelAccount || !pxe || !contractProofData) {
          console.error("Missing required data for removal with proof")
          setError("Missing required data for removal with proof")
          setIsRemovingZkID(false)
          return false
        }

        // Initialize queue service
        queueService = TransactionQueueService.getInstance()
        const actionType = "Remove ZKID"
        newQueueId = queueService.addToQueue(`${actionType} from Registry with Proof`, 180000)
        // Set the queueId in state
        setQueueId(newQueueId)

        const identityRegistryAddress = await AddressStorage.getIdentityRegistryAddress()
        if (!identityRegistryAddress) {
          console.error("Identity registry address not found in storage")
          setError(
            "Identity registry not deployed yet. Please reload the application to initialize it.",
          )
          setIsRemovingZkID(false)
          if (queueService && newQueueId) {
            queueService.updateStatus(
              newQueueId,
              "failed",
              100,
              "Identity registry not deployed yet",
            )
          }
          return false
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
        const txHash = (await removeZKID.txHash).toString()
        // Create transaction record
        TransactionService.createIdentityRegistryTransaction(
          newQueueId,
          txHash,
          actionType,
          verificationStatus.zkID.toString(),
        )
        queueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)
        const txResult = await removeZKID.txPromise

        // Update status to completed
        queueService.updateStatus(newQueueId, "success", 100, undefined, txResult.txHash)

        const completionTime = Date.now()

        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(newQueueId, "success", completionTime)

        if (removeZKID) {
          // Update local cache
          const accountAddress = kernelAccount.getAddress().toString()
          IdentityStorage.clearIdentityCache(accountAddress)

          setZkIDAdded(false)
          setRemovalSuccess(true)
          setError(null) // Clear any previous errors
        }
        setIsRemovingZkID(false)
        return true
      } catch (error) {
        console.error("Error removing ZKPassport ID with proof:", error)

        // Update queue status if queue service was initialized
        if (queueService && newQueueId) {
          queueService.updateStatus(
            newQueueId,
            "failed",
            100,
            error instanceof Error ? error.message : "Unknown error",
          )
        }

        if (error instanceof Error) {
          setError(`Failed to remove ZKPassport ID: ${error.message}`)
        } else {
          setError("An unknown error occurred while removing ZKPassport ID")
        }
        setIsRemovingZkID(false)
        return false
      }
    },
    [identityRegistryService, pxe, contractProofData, verificationStatus.zkID],
  )

  // Reset error state
  const resetError = useCallback(() => {
    setError(null)
  }, [])

  return {
    identityRegistryService,
    setIdentityRegistryService,
    // ZKPassport states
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
    // ZKPassport functions
    initZKPassport,
    checkExistingZkID,
    addZkIDtoRegistry,
    removeZkIDWithAddress,
    removeZkIDWithProof,
    resetError,
  }
}
