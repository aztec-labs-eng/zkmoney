import { useState, useCallback, useEffect } from "react"
import {
  useAssetContext,
  useAccountContext,
  useNetworkContext,
  useUIConfigContext,
} from "src/contexts"
import { UniqueNote } from "@aztec/aztec.js"
import { NoteStore } from "../types"
import { AccountStorage } from "src/backend"
import { NotesFilter } from "@aztec/stdlib/note"
import { TokenStorage } from "src/backend"

export const useNoteDiscovery = () => {
  const { assets, loadAssets, tokenService, globalTokens } = useAssetContext()
  const { obsidionAccount, switchAccount } = useAccountContext()
  const { pxe } = useNetworkContext()
  const { showNotes } = useUIConfigContext()

  const [notes, setNotes] = useState<NoteStore[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [shouldRefetch, setShouldRefetch] = useState(false)
  const [isVisible, setIsVisible] = useState(true)
  const [currentAccountAddress, setCurrentAccountAddress] = useState<string>("")

  // Track account changes
  useEffect(() => {
    if (obsidionAccount) {
      const newAddress = obsidionAccount.getAddress().toString()
      if (newAddress !== currentAccountAddress) {
        setCurrentAccountAddress(newAddress)
        setShouldRefetch(true)
      }
    }
  }, [obsidionAccount, currentAccountAddress])

  const linkNoteWithAsset = useCallback(
    (note: NoteStore) => {
      const contractAddress =
        note.processedNote?.header.contract_address || note.note.contractAddress
      console.log("Linking note with contract address:", contractAddress)

      const matchingAsset = globalTokens?.find(
        (token) => token.address.toLowerCase() === contractAddress.toLowerCase(),
      )

      if (!matchingAsset) {
        console.log("No matching asset found for address:", contractAddress)
      }

      const items = note.note.items || []
      let value = "N/A"
      const decimals = matchingAsset?.decimals || 0
      if (items[0]) {
        const rawValue = BigInt(items[0])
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
          owner: items[1] || "N/A",
          randomness: items[2] || "N/A",
        },
      }
    },
    [globalTokens],
  )

  const fetchNotes = useCallback(async () => {
    if (!obsidionAccount || !pxe || !showNotes || !tokenService) {
      return
    }

    setIsLoading(true)
    setError(null)

    try {
      const filter: NotesFilter = {
        recipient: obsidionAccount.getAddress(),
      }
      const newNotes = await pxe.getNotes(filter)

      if (!newNotes || newNotes.length === 0) {
        setNotes([])
        return
      }

      const noteRecords = await Promise.all(
        newNotes.map(async (note: UniqueNote) => {
          try {
            const blockNumber = await pxe.getBlockNumber()
            const noteRecord = {
              owner: obsidionAccount.getAddress().toString(),
              note: {
                contractAddress: note.contractAddress.toString(),
                storageSlot: note.storageSlot.toString(),
                recipient: note.recipient.toString(),
                txHash: note.txHash.toString(),
                nonce: note.noteNonce.toString(),
                items: note.note?.items.map((item) => item.toString()) || [],
              },
              blockNumber: blockNumber ?? 0,
            } as NoteStore

            const contractAddress = noteRecord.note.contractAddress

            // Check if this token exists in the global token list
            const existingToken = TokenStorage.getTokens().find(
              (token) => token.address === contractAddress,
            )

            // If not found, register it globally (without adding to account.tokens)
            if (!existingToken) {
              console.log("Registering new token in global registry:", contractAddress)

              // Add a basic token definition that can be enhanced later
              TokenStorage.addToken({
                address: contractAddress,
                name: "Unknown Token", // Placeholder name
                symbol: "???", // Placeholder symbol
                decimals: 18, // Default decimals
              })
            }

            return noteRecord
          } catch (err) {
            console.error("Error processing individual note:", err)
            return null
          }
        }),
      )

      const validNoteRecords = noteRecords.filter((note): note is NoteStore => note !== null)

      if (validNoteRecords.length === 0) {
        setNotes([])
        return
      }

      const processedNotes = validNoteRecords.map((note) => linkNoteWithAsset(note))
      setNotes(processedNotes)

      await loadAssets(true)
    } catch (error) {
      console.error("Error fetching notes:", error)
      setError("Failed to fetch notes. Please try again.")
      setNotes([])
    } finally {
      setIsLoading(false)
    }
  }, [obsidionAccount, pxe, showNotes, tokenService, loadAssets, linkNoteWithAsset])

  useEffect(() => {
    const handleVisibilityChange = () => {
      const isTabVisible = document.visibilityState === "visible"
      setIsVisible(isTabVisible)
      if (isTabVisible) {
        setShouldRefetch(true)
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityChange)

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setIsVisible(true)
          setShouldRefetch(true)
        } else {
          setIsVisible(false)
        }
      },
      { threshold: 0.1 },
    )

    const element = document.querySelector("#note-discovery-container")
    if (element) {
      observer.observe(element)
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange)
      observer.disconnect()
    }
  }, [])

  useEffect(() => {
    const loadInitialAssets = async () => {
      if (!tokenService || !assets || assets.length === 0) {
        try {
          await loadAssets()
          setShouldRefetch(true)
        } catch (error) {
          console.error("Error loading assets:", error)
          setError("Failed to load assets. Please try refreshing.")
        }
      }
    }
    loadInitialAssets()
  }, [tokenService])

  useEffect(() => {
    if (shouldRefetch && obsidionAccount && tokenService) {
      fetchNotes().catch((error) => {
        console.error("Error in notes fetch:", error)
        setError("Failed to fetch notes. Please try refreshing.")
        setNotes([])
      })
      setShouldRefetch(false)
    }
  }, [obsidionAccount, tokenService, assets, fetchNotes, shouldRefetch])

  const handleSwitchAccount = async (newAccountIndex: number) => {
    if (!AccountStorage.getCurrentAccount()) return

    try {
      setNotes([])
      setError(null)
      setIsLoading(true)

      await switchAccount(newAccountIndex)
      await loadAssets(true)
    } catch (error) {
      console.error("Error switching account:", error)
      setError("Failed to switch account. Please try again.")
    } finally {
      setIsLoading(false)
    }
  }

  const handleRefresh = useCallback(() => {
    setShouldRefetch(true)
  }, [])

  return {
    notes,
    isLoading,
    error,
    handleRefresh,
    handleSwitchAccount,
    pxe,
    tokenService,
    obsidionAccount,
  }
}
