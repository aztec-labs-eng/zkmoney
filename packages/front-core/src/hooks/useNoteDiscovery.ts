import { useState, useCallback, useEffect } from "react"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
// import { NotesFilter } from "@aztec/stdlib/note"
import {
  useAssetContext,
  useAccountContext,
  useAztecContext,
  useUIConfigContext,
} from "src/contexts"
import { AccountStorage, TokenStorage } from "src/backend"
import { NoteStore } from "../types"

export interface UseNoteDiscoveryOptions {
  isVisible?: boolean
  shouldRefetch?: boolean
  onRefetchComplete?: () => void
}

export const useNoteDiscovery = (options: UseNoteDiscoveryOptions = {}) => {
  const {
    isVisible = true,
    shouldRefetch: externalShouldRefetch = false,
    onRefetchComplete,
  } = options
  const { assets, loadAssets, tokenService } = useAssetContext()
  const { obsidionAccount, switchAccount } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const { showNotes } = useUIConfigContext()

  const [notes, setNotes] = useState<NoteStore[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [internalShouldRefetch, setInternalShouldRefetch] = useState(false)
  const [currentAccountAddress, setCurrentAccountAddress] = useState<string>("")

  // Combine internal and external refetch flags
  const shouldRefetch = internalShouldRefetch || externalShouldRefetch

  // Track account changes
  useEffect(() => {
    if (obsidionAccount) {
      const newAddress = obsidionAccount.getAddress().toString()
      if (newAddress !== currentAccountAddress) {
        setCurrentAccountAddress(newAddress)
        setInternalShouldRefetch(true)
      }
    }
  }, [obsidionAccount, currentAccountAddress])

  const linkNoteWithAsset = useCallback(async (note: NoteStore) => {
    const contractAddress = note.processedNote?.header.contract_address || note.note.contractAddress

    if (!assets) {
      throw new Error("Assets not loaded")
    }

    const matchingAsset = assets.find(
      (asset) => asset.address.toLowerCase() === contractAddress.toLowerCase(),
    )

    if (!matchingAsset) {
      console.log("No matching asset found for address:", contractAddress)
    }

    const items = note.note.items || []
    let value = "N/A"
    const decimals = matchingAsset?.decimals || 0

    if (items[2]) {
      const rawValue = BigInt(items[2])

      const divisor = BigInt(10 ** decimals)

      const trueValue = rawValue / divisor
      value = trueValue.toString()
    }

    return {
      ...note,
      tokenName: matchingAsset?.name || "Unknown Token",
      tokenSymbol: matchingAsset?.symbol || "",
      tokenDecimals: decimals,
      tokenLogo: matchingAsset?.logo || "",
      processedNote: {
        header: {
          contract_address: note.note.contractAddress,
          storage_slot: note.note.storageSlot,
          note_hash_counter: 0,
          nonce: note.note.nonce,
        },
        value,
        owner: items[0] || "N/A",
        randomness: items[1] || "N/A",
      },
    }
  }, [])

  // const fetchNotes = useCallback(async () => {
  //   if (!obsidionAccount || !obsidionWallet || !showNotes || !tokenService || !assets) {
  //     return
  //   }

  //   setIsLoading(true)
  //   setError(null)

  //   try {
  //     const tokens = await TokenStorage.get().getTokens()

  //     let newNotes: UniqueNote[] = []
  //     for (const token of tokens) {
  //       const filter: NotesFilter = {
  //         // recipient: obsidionAccount.getAddress(),
  //         scopes: [obsidionAccount.getAddress()],
  //         contractAddress: AztecAddress.fromString(token.address),
  //       }
  //       const _newNotes = await obsidionWallet.getNotes(filter)

  //       newNotes.push(..._newNotes)
  //     }

  //     if (!newNotes || newNotes.length === 0) {
  //       setNotes([])
  //       return
  //     }

  //     const noteRecords = await Promise.all(
  //       newNotes.map(async (note: UniqueNote) => {
  //         try {
  //           const blockNumber = await obsidionWallet.node.getBlockNumber()
  //           const noteRecord = {
  //             owner: obsidionAccount.getAddress().toString(),
  //             note: {
  //               contractAddress: note.contractAddress.toString(),
  //               storageSlot: note.storageSlot.toString(),
  //               recipient: note.recipient.toString(),
  //               txHash: note.txHash.toString(),
  //               nonce: note.noteNonce.toString(),
  //               items: note.note?.items.map((item) => item.toString()) || [],
  //             },
  //             blockNumber: blockNumber ?? 0,
  //           } as NoteStore

  //           const contractAddress = noteRecord.note.contractAddress

  //           // Check if this token exists in the global token list
  //           const existingToken = (await TokenStorage.get().getTokens()).find(
  //             (token) => token.address === contractAddress,
  //           )

  //           // If not found, register it globally (without adding to account.tokens)
  //           if (existingToken) {
  //             loadAssets({
  //               skipLocal: true,
  //               tokensToUpdateBalance: [existingToken],
  //             })
  //           } else {
  //             console.log("Registering new token in global registry:", contractAddress)

  //             const unknownToken = {
  //               address: contractAddress,
  //               name: "Unknown Token", // Placeholder name
  //               symbol: "???", // Placeholder symbol
  //               decimals: 18, // Default decimals
  //             }
  //             // Add a basic token definition that can be enhanced later
  //             await TokenStorage.get().addToken(unknownToken)

  //             loadAssets({
  //               skipLocal: true,
  //               tokensToUpdateBalance: [unknownToken],
  //             })
  //           }

  //           return noteRecord
  //         } catch (err) {
  //           console.error("Error processing individual note:", err)
  //           return null
  //         }
  //       }),
  //     )

  //     const validNoteRecords = noteRecords.filter((note): note is NoteStore => note !== null)

  //     if (validNoteRecords.length === 0) {
  //       setNotes([])
  //       return
  //     }

  //     const processedNotes = await Promise.all(
  //       validNoteRecords.map((note) => linkNoteWithAsset(note)),
  //     )
  //     setNotes(processedNotes)
  //   } catch (error) {
  //     console.error("Error fetching notes:", error)
  //     setError("Failed to fetch notes. Please try again.")
  //     setNotes([])
  //   } finally {
  //     setIsLoading(false)
  //   }
  // }, [showNotes, tokenService, obsidionWallet, assets, loadAssets, linkNoteWithAsset])

  useEffect(() => {
    const loadInitialAssets = async () => {
      if (!tokenService || !assets || assets.length === 0) {
        try {
          await loadAssets()
          setInternalShouldRefetch(true)
        } catch (error) {
          console.error("Error loading assets:", error)
          setError("Failed to load assets. Please try refreshing.")
        }
      }
    }
    loadInitialAssets()
  }, [tokenService])

  useEffect(() => {
    if (shouldRefetch && tokenService && assets) {
      // fetchNotes().catch((error) => {
      //   console.error("Error in notes fetch:", error)
      //   setError("Failed to fetch notes. Please try refreshing.")
      //   setNotes([])
      // })
      setInternalShouldRefetch(false)
      onRefetchComplete?.()
    }
    // }, [tokenService, assets, fetchNotes, shouldRefetch])
  }, [tokenService, assets, shouldRefetch])

  const handleSwitchAccount = async (newAccountIndex: number) => {
    if (!(await AccountStorage.get().getCurrentAccount())) return

    try {
      setNotes([])
      setError(null)
      setIsLoading(true)

      await switchAccount(newAccountIndex)

      // Necessary?
      await loadAssets({
        skipLocal: true,
      })
    } catch (error) {
      console.error("Error switching account:", error)
      setError("Failed to switch account. Please try again.")
    } finally {
      setIsLoading(false)
    }
  }

  const handleRefresh = useCallback(() => {
    setInternalShouldRefetch(true)
  }, [])

  return {
    notes,
    isLoading,
    error,
    handleRefresh,
    handleSwitchAccount,
    tokenService,
    obsidionAccount,
  }
}
