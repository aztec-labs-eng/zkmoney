// import { useState, useEffect, useCallback, useRef } from "react"
// import { AztecAddress } from "@aztec/aztec.js"
// import {
//   EmailRegistryService,
//   JWK_UPDATE_INTERVAL,
//   PublicKeyRegistry,
//   ContractService,
//   getPaymentOptions,
//   JwtInput,
//   QueueStatus,
//   prepareJwtFromGoogle,
//   DEFAULT_CONTRACTS,
// } from "@obsidion/sdk"
// import { CredentialResponse } from "@react-oauth/google"
// import {
//   LastJwkIdUpdateStorage,
//   EmailStorage,
//   NetworkStorage,
//   TransactionService,
//   getEstTime,
//   AddressBookStorage,
// } from "src/backend"
// import {
//   useAccountContext,
//   useContractServiceContext,
//   useUserPreferencesContext,
//   useAztecContext,
// } from "src/contexts"
// import { debounce } from "lodash-es"

// export interface GoogleAuthResult {
//   input: JwtInput
//   subHash: bigint
//   preEmailHash: bigint
//   email: string
// }

// // Improved type definitions for email lookup
// interface EmailLookupResult {
//   success: boolean
//   message: string
//   address?: string
//   isChecking: boolean
//   email?: string // Added to track the email that was looked up
// }

export enum EmailAction {
  Register = "Register Email",
  Change = "Change Email",
  Remove = "Remove Email",
}

// export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// export const useEmail = (registryUrl: string, googleClientId: string) => {
//   const { pxe, aztecNode } = useAztecContext()
//   const { obsidionDeployer } = useContractServiceContext()
//   const [emailRegistryService, setEmailRegistryService] = useState<EmailRegistryService | null>(
//     null,
//   )
//   const [nonce, setNonce] = useState("")
//   const { obsidionAccount } = useAccountContext()
//   const [isProcessing, setIsProcessing] = useState(false)
//   const [error, setError] = useState<string | null>(null)
//   const [success, setSuccess] = useState(false)
//   const { autoAddEmailRecipients } = useUserPreferencesContext()

//   // Use TransactionService
//   const transactionService = TransactionService.getInstance()

//   useEffect(() => {
//     const initEmailService = async () => {
//       if (!pxe || !aztecNode || !obsidionDeployer) return

//       try {
//         const admin = obsidionDeployer
//         if (!admin) return

//         const networkId = (await NetworkStorage.get().getNetwork()).id

//         const emailRegistryAddress = await ContractService.getInstance().getContractAddress(
//           DEFAULT_CONTRACTS.emailRegistry,
//         )
//         let emailRegistryService
//         if (!emailRegistryAddress) {
//           emailRegistryService = new EmailRegistryService(
//             admin,
//             registryUrl,
//             googleClientId,
//             networkId,
//           )
//         } else {
//           emailRegistryService = new EmailRegistryService(
//             admin,
//             registryUrl,
//             googleClientId,
//             networkId,
//             emailRegistryAddress,
//           )
//         }

//         setEmailRegistryService(emailRegistryService)
//       } catch (error) {
//         console.log("Error initializing email registry service", error)
//       }
//     }
//     initEmailService()
//   }, [pxe, aztecNode, obsidionDeployer])

//   // periodical check if jwik isn't expired and update jwk if expired
//   useEffect(() => {
//     const checkJwikExpiration = async () => {
//       if (!emailRegistryService) return

//       await (async () => {
//         const lastUpdate = await LastJwkIdUpdateStorage.get().getLastJwkIdUpdateCheck()
//         if (!lastUpdate) return

//         const now = Date.now()

//         if (lastUpdate && now - lastUpdate > JWK_UPDATE_INTERVAL) {
//           await emailRegistryService.checkAndUpdateJWK_ID(obsidionAccount)
//           await LastJwkIdUpdateStorage.get().setLastJwkIdUpdateCheck(now)
//         }
//       })()
//     }
//     checkJwikExpiration()
//   }, [emailRegistryService])

//   useEffect(() => {
//     const getNonce = async () => {
//       if (!pxe) return
//       const blockNumber = await pxe.getBlockNumber()
//       setNonce(blockNumber.toString())
//     }
//     getNonce()
//   }, [pxe])

//   // Reusable function to process Google credential
//   const processGoogleCredential = useCallback(
//     async (credential: string): Promise<GoogleAuthResult | null> => {
//       if (!credential) {
//         setError("No credential received from Google")
//         return null
//       }

//       try {
//         const publicKeyRegistry = new PublicKeyRegistry()
//         const processedResult = await prepareJwtFromGoogle(credential, publicKeyRegistry)

//         // Map the returned fields to match our interface
//         const result: GoogleAuthResult = {
//           input: processedResult.input,
//           subHash: processedResult.subHash,
//           preEmailHash: processedResult.emailHash, // Map emailHash to preEmailHash
//           email: processedResult.email,
//         }

//         return result
//       } catch (err) {
//         console.error("Error processing Google credential:", err)
//         setError(
//           `Failed to process Google login: ${err instanceof Error ? err.message : "Unknown error"}`,
//         )
//         return null
//       }
//     },
//     [],
//   )

//   // Callback for handling Google login success for adding/changing email
//   const handleAddEmailSuccess = useCallback(
//     async (
//       credentialResponse: CredentialResponse,
//       isChangingEmail: boolean = false,
//       currentEmail?: string,
//     ) => {
//       if (!emailRegistryService || !obsidionAccount || !pxe) {
//         setError("Email registry not initialized")
//         return false
//       }

//       if (!credentialResponse.credential) {
//         setError("No credential received from Google")
//         return false
//       }

//       setIsProcessing(true)
//       setError(null)
//       setSuccess(false)

//       try {
//         const result = await processGoogleCredential(credentialResponse.credential)
//         if (!result) return false

//         const { input, subHash, preEmailHash, email } = result

//         //check if the email has already been registered to improve ux, fail if already found
//         const lookupResult = await autoLookupEmailAddress(email)
//         if (lookupResult.success) {
//           throw new Error("Email already registered")
//         }

//         // Create transaction queue item using TransactionService
//         const newQueueId = await transactionService.startTrackingTx(
//           isChangingEmail ? EmailAction.Change : EmailAction.Register,
//           await getEstTime(240000),
//           emailRegistryService,
//         )

//         const paymentOptions = await getPaymentOptions(obsidionAccount.getAddress(), false)

//         try {
//           const txResult =
//             isChangingEmail && currentEmail
//               ? await emailRegistryService.changeEmail(
//                   obsidionAccount,
//                   currentEmail,
//                   input,
//                   preEmailHash,
//                   subHash,
//                   paymentOptions,
//                 )
//               : await emailRegistryService.registerEmail(
//                   obsidionAccount,
//                   input,
//                   preEmailHash,
//                   subHash,
//                   paymentOptions,
//                 )

//           // Create transaction record and update hash
//           const txHash = (await txResult.txHash).toString()
//           //this could be
//           transactionService.recordTransaction(
//             newQueueId,
//             txHash,
//             isChangingEmail ? EmailAction.Change : EmailAction.Register,
//             {
//               email,
//             },
//           )
//           const finalResult = await txResult.txPromise

//           // Complete the transaction
//           transactionService.completeTransaction(
//             newQueueId,
//             QueueStatus.SUCCESS,
//             finalResult.txHash,
//           )

//           // Update email in local storage
//           await EmailStorage.get().saveEmailToCache(
//             obsidionAccount.getAddress().toString(),
//             finalResult.email,
//           )

//           setSuccess(true)
//           return true
//         } catch (err) {
//           // Update status to failed
//           transactionService.completeTransaction(
//             newQueueId,
//             QueueStatus.FAILED,
//             undefined,
//             err instanceof Error ? err.message : "Unknown error",
//           )

//           throw err
//         }
//       } catch (err) {
//         console.error(isChangingEmail ? "Failed to change email:" : "Failed to add email:", err)

//         // Preserve specific error messages, otherwise use generic message
//         const errorMessage = err instanceof Error ? err.message : "Unknown error"
//         if (errorMessage === "Email already registered") {
//           setError("Email already registered")
//         } else {
//           setError(
//             isChangingEmail
//               ? "Failed to change email. Please try again."
//               : "Failed to add email. Please try again.",
//           )
//         }
//         return false
//       } finally {
//         setIsProcessing(false)
//       }
//     },
//     [emailRegistryService, obsidionAccount, pxe, processGoogleCredential],
//   )

//   // Callback for handling Google login success for unlinking email
//   const handleUnlinkEmailSuccess = useCallback(
//     async (credentialResponse: CredentialResponse) => {
//       if (!emailRegistryService || !obsidionAccount || !pxe) {
//         setError("Email registry not initialized")
//         return false
//       }

//       if (!credentialResponse.credential) {
//         setError("No credential received from Google")
//         return false
//       }

//       setIsProcessing(true)
//       setError(null)
//       setSuccess(false)

//       try {
//         const result = await processGoogleCredential(credentialResponse.credential)
//         if (!result) return false

//         const { input, email } = result

//         // Create transaction queue item using TransactionService
//         const newQueueId = await transactionService.startTrackingTx(
//           EmailAction.Remove,
//           await getEstTime(240000),
//           emailRegistryService,
//         )

//         const paymentOptions = await getPaymentOptions(obsidionAccount.getAddress(), false)

//         try {
//           const txResult = await emailRegistryService.removeEmailWithProof(
//             obsidionAccount,
//             input,
//             paymentOptions,
//           )

//           // Create transaction record
//           const txHash = (await txResult.txHash).toString()
//           transactionService.recordTransaction(newQueueId, txHash, EmailAction.Remove, {
//             email,
//           })
//           const finalResult = await txResult.txPromise

//           // Complete the transaction
//           transactionService.completeTransaction(
//             newQueueId,
//             QueueStatus.SUCCESS,
//             finalResult.txHash,
//           )

//           // Check if the removed email is the same as the one stored for the current account
//           const currentAccountAddress = obsidionAccount.getAddress().toString()
//           const storedEmail = await EmailStorage.get().getRegisteredEmail(currentAccountAddress)

//           if (storedEmail && storedEmail === email) {
//             await EmailStorage.get().removeEmailFromRegistry(currentAccountAddress)
//           }

//           setSuccess(true)
//           return true
//         } catch (err) {
//           // Update status to failed
//           transactionService.completeTransaction(
//             newQueueId,
//             QueueStatus.FAILED,
//             undefined,
//             err instanceof Error ? err.message : "Unknown error",
//           )

//           throw err
//         }
//       } catch (err) {
//         console.error("Failed to unlink email:", err)
//         setError("Failed to unlink email. Please try again.")
//         return false
//       } finally {
//         setIsProcessing(false)
//       }
//     },
//     [emailRegistryService, obsidionAccount, pxe, processGoogleCredential],
//   )

//   // Callback for handling email removal
//   const handleRemoveEmailSuccess = useCallback(
//     async (email: string) => {
//       if (!emailRegistryService || !obsidionAccount || !pxe) {
//         setError("Email registry not initialized")
//         return false
//       }

//       setIsProcessing(true)
//       setError(null)
//       setSuccess(false)

//       try {
//         // Create transaction queue item using TransactionService
//         const newQueueId = await transactionService.startTrackingTx(
//           EmailAction.Remove,
//           await getEstTime(180000),
//           emailRegistryService,
//         )

//         const paymentOptions = await getPaymentOptions(obsidionAccount.getAddress(), false)

//         try {
//           const txResult = await emailRegistryService.removeEmail(
//             obsidionAccount,
//             email,
//             paymentOptions,
//           )

//           // Create transaction record and update hash
//           const txHash = (await txResult.txHash).toString()
//           transactionService.recordTransaction(newQueueId, txHash, EmailAction.Remove, {
//             email,
//           })

//           // Wait for transaction to be mined
//           const finalResult = await txResult.txPromise

//           if (!finalResult.txHash) {
//             throw new Error("Failed to remove email")
//           }

//           // Complete the transaction
//           transactionService.completeTransaction(
//             newQueueId,
//             QueueStatus.SUCCESS,
//             finalResult.txHash,
//           )

//           // Remove from local storage
//           await EmailStorage.get().removeEmailFromRegistry(obsidionAccount.getAddress().toString())

//           setSuccess(true)
//           return true
//         } catch (err) {
//           // Update status to failed
//           transactionService.completeTransaction(
//             newQueueId,
//             QueueStatus.FAILED,
//             undefined,
//             err instanceof Error ? err.message : "Unknown error",
//           )
//           throw err
//         }
//       } catch (err) {
//         console.error("Failed to remove email:", err)
//         setError("Failed to remove email. Please try again.")
//         return false
//       } finally {
//         setIsProcessing(false)
//       }
//     },
//     [emailRegistryService, obsidionAccount, pxe],
//   )

//   // Helper function to get registered email for an address
//   const getEmailForAddress = useCallback(async (address: string): Promise<string | null> => {
//     try {
//       return await EmailStorage.get().getRegisteredEmail(address)
//     } catch (error) {
//       console.error("Error getting email for address:", error)
//       return null
//     }
//   }, [])

//   // Auto-lookup function that checks backend first, then blockchain if needed
//   const autoLookupEmailAddress = useCallback(
//     async (email: string): Promise<EmailLookupResult> => {
//       if (!emailRegistryService || !pxe || !obsidionAccount) {
//         return {
//           success: false,
//           message: "Email registry service not available",
//           isChecking: false,
//         }
//       }

//       if (!EMAIL_REGEX.test(email)) {
//         return {
//           success: false,
//           message: "Invalid email format",
//           isChecking: false,
//         }
//       }

//       try {
//         // First check if the email hash exists in the backend database
//         const emailExists = await emailRegistryService.checkEmailHash(email)

//         // If email doesn't exist, return early with payment link message
//         if (!emailExists) {
//           return {
//             success: false,
//             message: "Email not found in registry, will generate paylink",
//             isChecking: false,
//           }
//         }

//         // Only query the blockchain if the email exists in our backend
//         const associatedAddress = await emailRegistryService.getRegisteredAddress(
//           email,
//           obsidionAccount,
//         )
//         console.log("associatedAddress: ", associatedAddress)

//         if (associatedAddress) {
//           // Register the address with PXE
//           const aztecAddress = AztecAddress.fromString(associatedAddress)
//           if (!(await aztecAddress.isValid())) {
//             return {
//               success: false,
//               message: "Invalid address format",
//               isChecking: false,
//             }
//           }
//           await pxe.registerSender(aztecAddress)

//           return {
//             success: true,
//             message: `Address found for ${email}: ${associatedAddress.substring(
//               0,
//               6,
//             )}...${associatedAddress.substring(associatedAddress.length - 4)}`,
//             address: associatedAddress,
//             isChecking: false,
//           }
//         } else {
//           return {
//             success: false,
//             message: "No registered address found for this email, will generate paylink",
//             isChecking: false,
//           }
//         }
//       } catch (err) {
//         console.error("Failed to lookup email:", err)

//         let errorMessage = "Could not find email in registry"
//         if (err instanceof Error) {
//           errorMessage = err.message
//         }

//         return {
//           success: false,
//           message: errorMessage,
//           isChecking: false,
//         }
//       }
//     },
//     [emailRegistryService, pxe, obsidionAccount],
//   )

//   const autoAddEmailRecipient = async (email: string, address: string) => {
//     if (autoAddEmailRecipients) {
//       try {
//         console.log("Auto-adding email recipient to address book:", email, "->", address)
//         await AddressBookStorage.get().addAutoEntry(email, address)
//       } catch (error) {
//         console.warn("Failed to auto-add email recipient to address book:", error)
//       }
//     }
//   }

//   const decodeEmail = async (processedJwt: JwtInput) => {
//     if (!emailRegistryService) {
//       throw new Error("Email registry service not initialized")
//     }
//     return await emailRegistryService.decodeEmail(processedJwt)
//   }

//   // Helper function for email lookup logic
//   const performEmailLookup = useCallback(
//     async (email: string, checkHashFirst: boolean = true): Promise<EmailLookupResult> => {
//       if (!emailRegistryService || !pxe || !obsidionAccount) {
//         return {
//           success: false,
//           message: "Email registry service not available",
//           isChecking: false,
//         }
//       }

//       try {
//         // Conditionally check if the email hash exists in the backend database
//         if (checkHashFirst) {
//           const emailExists = await emailRegistryService.checkEmailHash(email)
//           if (!emailExists) {
//             return {
//               success: false,
//               message: "Email not found in registry",
//               isChecking: false,
//             }
//           }
//         }

//         // Query the blockchain for the associated address
//         const associatedAddress = await emailRegistryService.getRegisteredAddress(
//           email,
//           obsidionAccount,
//         )

//         if (associatedAddress) {
//           // Register the address with PXE
//           const aztecAddress = AztecAddress.fromString(associatedAddress)
//           if (!(await aztecAddress.isValid())) {
//             return {
//               success: false,
//               message: "Invalid address format",
//               isChecking: false,
//             }
//           }
//           await pxe.registerSender(aztecAddress)

//           return {
//             success: true,
//             message: `Address found for ${email}: ${associatedAddress.substring(
//               0,
//               6,
//             )}...${associatedAddress.substring(associatedAddress.length - 4)}`,
//             address: associatedAddress,
//             isChecking: false,
//           }
//         } else {
//           return {
//             success: false,
//             message: "No registered address found for this email",
//             isChecking: false,
//           }
//         }
//       } catch (err) {
//         console.error("Failed to lookup email:", err)

//         let errorMessage = "Failed to lookup email address"
//         if (err instanceof Error) {
//           errorMessage = err.message
//         }

//         return {
//           success: false,
//           message: errorMessage,
//           isChecking: false,
//         }
//       }
//     },
//     [emailRegistryService, pxe, obsidionAccount],
//   )

//   //same as lookupemailaddress without checkEmailHash
//   const lookupEmailAdressRaw = useCallback(
//     async (email: string): Promise<EmailLookupResult> => {
//       return performEmailLookup(email, false)
//     },
//     [performEmailLookup],
//   )

//   // Validate and update email contact address if needed
//   const validateAndUpdateEmailContact = useCallback(
//     async (
//       email: string,
//     ): Promise<{ success: boolean; address?: string; wasUpdated?: boolean }> => {
//       if (!emailRegistryService || !pxe || !obsidionAccount) {
//         return { success: false }
//       }

//       if (!EMAIL_REGEX.test(email)) {
//         return { success: false }
//       }

//       try {
//         // Get current address book entry for this email
//         const currentEntries = await AddressBookStorage.get().getEntries()
//         const existingEntry = currentEntries.find((entry) => entry.email === email)

//         if (!existingEntry) {
//           // No existing entry, just lookup and return
//           const lookupResult = await lookupEmailAdressRaw(email)
//           return {
//             success: lookupResult.success,
//             address: lookupResult.address,
//             wasUpdated: false,
//           }
//         }

//         // Check if the registry has updated information for this email
//         const lookupResult = await lookupEmailAdressRaw(email)

//         if (!lookupResult.success) {
//           // Email not found in registry anymore
//           if (existingEntry.address) {
//             // Clear the address but keep the email entry
//             try {
//               const updatedEntry = { ...existingEntry, address: "" }
//               await AddressBookStorage.get().modifyEntryFromRegistry(
//                 updatedEntry,
//                 existingEntry.address,
//               )
//               return { success: false, wasUpdated: true }
//             } catch (error) {
//               console.error("Failed to update address book entry:", error)
//               return { success: false, wasUpdated: false }
//             }
//           }
//           return { success: false, wasUpdated: false }
//         }

//         // Registry lookup successful
//         if (lookupResult.address && lookupResult.address !== existingEntry.address) {
//           // Address has changed in registry - update the address book
//           try {
//             // Check if another entry already has this new address
//             const conflictingEntry = currentEntries.find(
//               (e) => e.address === lookupResult.address && e !== existingEntry,
//             )

//             if (conflictingEntry) {
//               await AddressBookStorage.get().removeEntry(conflictingEntry.address)
//             }

//             // Update the existing entry with new address
//             const updatedEntry = { ...existingEntry, address: lookupResult.address }
//             await AddressBookStorage.get().modifyEntryFromRegistry(
//               updatedEntry,
//               existingEntry.address,
//             )

//             return {
//               success: true,
//               address: lookupResult.address,
//               wasUpdated: true,
//             }
//           } catch (error) {
//             console.error("Failed to update address book entry:", error)
//             return {
//               success: true,
//               address: lookupResult.address,
//               wasUpdated: false,
//             }
//           }
//         }

//         // Address matches, no update needed
//         return {
//           success: true,
//           address: existingEntry.address,
//           wasUpdated: false,
//         }
//       } catch (error) {
//         console.error("Failed to validate email contact:", error)
//         return { success: false }
//       }
//     },
//     [emailRegistryService, pxe, obsidionAccount, lookupEmailAdressRaw],
//   )

//   const lookupEmailAddress = useCallback(
//     async (email: string): Promise<EmailLookupResult> => {
//       return performEmailLookup(email, true)
//     },
//     [performEmailLookup],
//   )

//   const resetState = useCallback(() => {
//     setError(null)
//     setSuccess(false)
//   }, [])

//   return {
//     registryUrl,
//     emailRegistryService,
//     setEmailRegistryService,
//     nonce,
//     isProcessing,
//     error,
//     success,
//     handleAddEmailSuccess,
//     handleUnlinkEmailSuccess,
//     handleRemoveEmailSuccess,
//     getEmailForAddress,
//     lookupEmailAddress,
//     autoLookupEmailAddress,
//     resetState,
//     processGoogleCredential,
//     autoAddEmailRecipient,
//     decodeEmail,
//     lookupEmailAdressRaw,
//     validateAndUpdateEmailContact,
//   }
// }

// // Custom hook for auto email lookup with debouncing
// export const useAutoEmailLookup = (
//   registryUrl: string,
//   googleClientId: string,
//   email: string,
//   debounceMs: number = 750,
// ) => {
//   const [isLooking, setIsLooking] = useState(false)
//   const [lookupResult, setLookupResult] = useState<EmailLookupResult | null>(null)
//   const [lookupError, setLookupError] = useState<string | null>(null)
//   const { autoLookupEmailAddress } = useEmail(registryUrl, googleClientId)
//   const debouncedLookupRef = useRef<ReturnType<typeof debounce>>()

//   // Reset states when email changes
//   useEffect(() => {
//     setLookupResult(null)
//     setLookupError(null)
//   }, [email])

//   // Initialize debounced lookup function
//   useEffect(() => {
//     debouncedLookupRef.current = debounce(async (emailToLookup: string) => {
//       // Skip if invalid email or no lookup function
//       if (!EMAIL_REGEX.test(emailToLookup) || !autoLookupEmailAddress) {
//         return
//       }

//       // Skip if we already have a result for this email
//       if (lookupResult?.email === emailToLookup) {
//         return
//       }

//       setIsLooking(true)
//       setLookupError(null)

//       try {
//         const result = await autoLookupEmailAddress(emailToLookup)
//         setLookupResult({
//           ...result,
//           email: emailToLookup, // Store the email we looked up
//         })
//       } catch (error) {
//         console.error("Auto lookup failed:", error)
//         setLookupError(error instanceof Error ? error.message : "Failed to lookup email")
//         setLookupResult(null)
//       } finally {
//         setIsLooking(false)
//       }
//     }, debounceMs)

//     // Cleanup debounced function
//     return () => {
//       debouncedLookupRef.current?.cancel()
//     }
//   }, [autoLookupEmailAddress, debounceMs, lookupResult])

//   // Trigger lookup when email changes
//   useEffect(() => {
//     if (!EMAIL_REGEX.test(email)) return
//     debouncedLookupRef.current?.(email)

//     // Cleanup on unmount or email change
//     return () => {
//       debouncedLookupRef.current?.cancel()
//     }
//   }, [email])

//   return {
//     isLooking,
//     lookupResult,
//     lookupError,
//     setLookupResult,
//   }
// }

export const useEmail = (registryUrl: string, googleClientId: string) => {
  return {
    getEmailForAddress: async (address: string) => {
      return ""
    },
  }
}
