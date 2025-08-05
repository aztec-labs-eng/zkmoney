import { useEffect, useCallback, useRef, useState } from "react"
import { IdentityStorage, TransactionService } from "src/backend"
import { useNetworkContext, useContractServiceContext, useAccountContext } from "src/contexts"
import {
  IdentityRegistryService,
  ZKPassportHelper,
  ContractProofData,
  IdentityTransactionResult,
  ContractService,
  getPaymentOptions,
  QueueStatus,
  TransactionProgress,
} from "@obsidion/sdk"
import { ProofResult, QueryResult, QueryResultErrors, ZKPassport } from "@zkpassport/sdk"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { ObsidionAccountWalletWithKey } from "src/backend"
import assert from "assert"
import { AztecAddress } from "@aztec/aztec.js"

export interface VerificationStatus {
  verified: boolean
  zkID: bigint
  completed: boolean
}

export const useIdentityRegistry = () => {
  const { pxe, aztecNode } = useNetworkContext()
  const { obsidionDeployer } = useContractServiceContext()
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
  const { obsidionAccount } = useAccountContext()

  // Use refs to store proofs to avoid state update issues
  const proofsRef = useRef<ProofResult[]>([])

  useEffect(() => {
    const initIdentityRegistryService = async () => {
      if (!pxe || !aztecNode || !obsidionDeployer) return

      try {
        const admin = obsidionDeployer

        if (!admin) return

        const identityRegistryAddress = await ContractService.getInstance().getContractAddress(
          "identityRegistry",
        )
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
  }, [pxe, aztecNode, obsidionDeployer])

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
  }, [])

  const checkOtherUserZkID = useCallback(
    async (address: string) => {
      if (!identityRegistryService || !address || !obsidionAccount) return false
      try {
        const aztecAddress = AztecAddress.fromString(address)
        const result = await identityRegistryService.checkOtherUserZkID(
          obsidionAccount,
          aztecAddress,
        )
        return result
      } catch (error) {
        console.error("Error checking other user ZKID:", error)
        return false
      }
    },
    [identityRegistryService],
  )

  const checkExistingZkID = useCallback(
    async (obsidionAccount?: ObsidionAccountWalletWithKey) => {
      try {
        if (!identityRegistryService || !obsidionAccount || !pxe) {
          setZkIDAdded(false)
          return false
        }

        const accountAddress = obsidionAccount.getAddress().toString()

        // Always check on-chain state to verify it actually exists
        const existsOnChain = await identityRegistryService.checkExistingzkID(obsidionAccount)

        if (existsOnChain) {
          // ZK ID exists on-chain, update local storage and UI
          IdentityStorage.saveIdentityToCache(accountAddress, true)
          setZkIDAdded(true)
          console.log("ZKPassport ID exists on-chain for current account")
        } else {
          // ZK ID doesn't exist on-chain, remove from local storage
          IdentityStorage.clearIdentityCache(accountAddress)
          setZkIDAdded(false)
          console.log("No ZKPassport ID found on-chain, cleared local storage")
        }

        return existsOnChain
      } catch (error) {
        console.error("Error checking existing ZKPassport ID:", error)
        setZkIDAdded(false)
        return false
      }
    },
    [identityRegistryService, pxe],
  )

  const addZkIDtoRegistry = useCallback(
    async (obsidionAccount?: ObsidionAccountWalletWithKey) => {
      let queueService: TransactionQueueService | undefined
      let newQueueId: string | undefined

      try {
        if (!obsidionAccount) return false

        setIsAddingZkID(true)
        if (!identityRegistryService || !contractProofData || !obsidionAccount || !pxe) {
          console.error("Identity registry service or contract proof data not found")
          setError(
            "Missing required data: " +
              (!identityRegistryService ? "Identity registry service not found. " : "") +
              (!contractProofData ? "Contract proof data not found. " : "") +
              (!obsidionAccount ? "Kernel account not found. " : "") +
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

        const identityRegistryAddress = await identityRegistryService.getIdentityRegistry()
        assert(identityRegistryAddress, "Identity registry not deployed yet")
        setIsAddingZkID(false)
        if (queueService && newQueueId && !identityRegistryAddress) {
          queueService.updateStatus(
            newQueueId,
            QueueStatus.FAILED,
            TransactionProgress.FAILED,
            "Identity registry not deployed yet",
          )
        }
        const paymentOptions = await getPaymentOptions(false)

        const addZKID: IdentityTransactionResult = await identityRegistryService.add_zkID(
          obsidionAccount,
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
        queueService.updateStatus(
          newQueueId,
          QueueStatus.MINING,
          TransactionProgress.MINING,
          undefined,
          txHash,
        )

        const txResult = await addZKID.txPromise
        // Update status to completed
        queueService.updateStatus(
          newQueueId,
          QueueStatus.SUCCESS,
          TransactionProgress.SUCCESS,
          undefined,
          txResult.txHash,
        )

        const completionTime = Date.now()

        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(
          newQueueId,
          QueueStatus.SUCCESS,
          completionTime,
        )

        if (addZKID) {
          // Update local cache
          const accountAddress = obsidionAccount.getAddress().toString()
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
            QueueStatus.FAILED,
            TransactionProgress.FAILED,
            error instanceof Error ? error.message : "Unknown error",
          )
          TransactionService.updateTransactionCompletion(newQueueId, QueueStatus.FAILED, Date.now())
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
    async (obsidionAccount?: ObsidionAccountWalletWithKey) => {
      let queueService: TransactionQueueService | undefined
      let newQueueId: string | undefined

      try {
        if (!obsidionAccount) return false

        setIsRemovingZkID(true)
        setRemovalSuccess(false)

        if (!identityRegistryService || !obsidionAccount || !pxe) {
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
        const identityRegistryAddress = await identityRegistryService.getIdentityRegistry()
        assert(identityRegistryAddress, "Identity registry not deployed yet")
        setIsRemovingZkID(false)
        if (queueService && newQueueId && !identityRegistryAddress) {
          queueService.updateStatus(
            newQueueId,
            QueueStatus.FAILED,
            TransactionProgress.FAILED,
            "Identity registry not deployed yet",
          )
        }

        console.log("Using Identity Registry at address:", identityRegistryAddress.toString())
        const paymentOptions = await getPaymentOptions(false)

        const removeZKID: IdentityTransactionResult =
          await identityRegistryService.remove_zkID_with_address(obsidionAccount, paymentOptions)
        console.log("ZKPassport ID removed from registry:", removeZKID)
        const txHash = (await removeZKID.txHash).toString()
        // Create transaction record
        TransactionService.createIdentityRegistryTransaction(
          newQueueId,
          txHash,
          actionType,
          "0", // We don't have a specific zkID when removing by address, using "0" as placeholder
        )
        queueService.updateStatus(
          newQueueId,
          QueueStatus.MINING,
          TransactionProgress.MINING,
          undefined,
          txHash,
        )
        const txResult = await removeZKID.txPromise

        // Update status to completed
        queueService.updateStatus(
          newQueueId,
          QueueStatus.SUCCESS,
          TransactionProgress.SUCCESS,
          undefined,
          txResult.txHash,
        )

        const completionTime = Date.now()

        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(
          newQueueId,
          QueueStatus.SUCCESS,
          completionTime,
        )

        if (removeZKID) {
          // Update local cache
          const accountAddress = obsidionAccount.getAddress().toString()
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
            QueueStatus.FAILED,
            TransactionProgress.FAILED,
            error instanceof Error ? error.message : "Unknown error",
          )
          TransactionService.updateTransactionCompletion(newQueueId, QueueStatus.FAILED, Date.now())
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
    async (obsidionAccount?: ObsidionAccountWalletWithKey) => {
      let queueService: TransactionQueueService | undefined
      let newQueueId: string | undefined

      try {
        if (!obsidionAccount) return false

        setIsRemovingZkID(true)
        setRemovalSuccess(false)

        if (!identityRegistryService || !obsidionAccount || !pxe || !contractProofData) {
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

        const identityRegistryAddress = await identityRegistryService.getIdentityRegistry()
        assert(identityRegistryAddress, "Identity registry not deployed yet")
        setIsRemovingZkID(false)
        if (queueService && newQueueId && !identityRegistryAddress) {
          queueService.updateStatus(
            newQueueId,
            QueueStatus.FAILED,
            TransactionProgress.FAILED,
            "Identity registry not deployed yet",
          )
        }

        console.log("Using Identity Registry at address:", identityRegistryAddress.toString())
        const paymentOptions = await getPaymentOptions(false)

        // Call the actual removal function with proof
        const removeZKID = await identityRegistryService.remove_zkID_with_proof(
          obsidionAccount,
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
        queueService.updateStatus(
          newQueueId,
          QueueStatus.MINING,
          TransactionProgress.MINING,
          undefined,
          txHash,
        )
        const txResult = await removeZKID.txPromise

        // Update status to completed
        queueService.updateStatus(
          newQueueId,
          QueueStatus.SUCCESS,
          TransactionProgress.SUCCESS,
          undefined,
          txResult.txHash,
        )

        const completionTime = Date.now()

        // Update transaction with completion information
        TransactionService.updateTransactionCompletion(
          newQueueId,
          QueueStatus.SUCCESS,
          completionTime,
        )

        if (removeZKID) {
          // Update local cache
          const accountAddress = obsidionAccount.getAddress().toString()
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
            QueueStatus.FAILED,
            TransactionProgress.FAILED,
            error instanceof Error ? error.message : "Unknown error",
          )
          TransactionService.updateTransactionCompletion(newQueueId, QueueStatus.FAILED, Date.now())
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
    checkOtherUserZkID,
  }
}
