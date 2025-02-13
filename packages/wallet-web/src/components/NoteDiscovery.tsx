import React, { useEffect, useState, useCallback } from "react"
import { useAssetContext, useAccountContext, usePXEContext } from "src/contexts"
import { useAdvancedSettingsContext } from "src/contexts/AdvancedSettingsContext"
import { NotesFilter } from "@aztec/circuit-types"
import { UniqueNote } from "@aztec/aztec.js"
import { NoteCard } from "./NoteDiscovery/NoteCard"
import { NoteStore } from "../types"
import { AccountsManager } from "./modals/AccountsManager"
import { AccountCreate } from "./modals/AccountCreate"
import { AccountStorage } from "src/backend"

export function NoteDiscovery() {
  const { assets, loadAssets, accountTokenService, globalTokens } = useAssetContext()
  const { kernelAccount, switchAccount } = useAccountContext()
  const { pxe } = usePXEContext()
  const { showNotes } = useAdvancedSettingsContext()

  const [notes, setNotes] = useState<NoteStore[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [accountSwitchModalOpen, setAccountSwitchModalOpen] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [accountCreateModalOpen, setAccountCreateModalOpen] = useState(false)
  const [shouldRefetch, setShouldRefetch] = useState(false)
  const [isVisible, setIsVisible] = useState(true)

  // Set up visibility tracking
  useEffect(() => {
    const handleVisibilityChange = () => {
      const isTabVisible = document.visibilityState === 'visible'
      setIsVisible(isTabVisible)
      if (isTabVisible) {
        setShouldRefetch(true)
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    
    // Also track route changes if this is rendered conditionally
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setIsVisible(true)
          setShouldRefetch(true)
        } else {
          setIsVisible(false)
        }
      },
      { threshold: 0.1 }
    )

    const element = document.querySelector('#note-discovery-container')
    if (element) {
      observer.observe(element)
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      observer.disconnect()
    }
  }, [])

  const linkNoteWithAsset = useCallback((note: NoteStore) => {
    const contractAddress = note.processedNote?.header.contract_address || note.note.contractAddress
    console.log('Linking note with contract address:', contractAddress)
    
    // Use globalTokens instead of assets for matching
    const matchingAsset = globalTokens?.find(
      (token) => token.address.toLowerCase() === contractAddress.toLowerCase(),
    )
    
    if (!matchingAsset) {
      console.log('No matching asset found for address:', contractAddress)
    }

    // Process note value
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
      }
    }
  }, [globalTokens])

  const fetchNotes = useCallback(async () => {
    if (!kernelAccount || !pxe || !showNotes || !accountTokenService) {
      return
    }

    setIsLoading(true)
    setError(null)
    
    try {
      const filter: NotesFilter = {
        owner: kernelAccount.getAddress(),
      }
      const newNotes = await pxe.getNotes(filter)

      // Handle null or empty notes array - this is a valid state, not an error
      if (!newNotes || newNotes.length === 0) {
        setNotes([])
        return
      }

      const noteRecords = await Promise.all(
        newNotes.map(async (note: UniqueNote) => {
          try {
            const blockNumber = await pxe.getBlockNumber()
            const noteRecord = {
              owner: kernelAccount.getAddress().toString(),
              note: {
                contractAddress: note.contractAddress.toString(),
                storageSlot: note.storageSlot.toString(),
                noteTypeId: note.noteTypeId.toString(),
                txHash: note.txHash.toString(),
                nonce: note.nonce.toString(),
                items: note.note?.items.map((item) => item.toString()) || [],
              },
              blockNumber: blockNumber ?? 0,
            } as NoteStore

            // Ensure the token is added to the current account's token list
            const contractAddress = noteRecord.note.contractAddress
            const currentAccount = AccountStorage.getCurrentAccount()
            if (currentAccount && !currentAccount.tokens.includes(contractAddress)) {
              console.log('Adding token to current account:', contractAddress)
              currentAccount.tokens.push(contractAddress)
              AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
            }

            return noteRecord
          } catch (err) {
            console.error("Error processing individual note:", err)
            return null
          }
        })
      )

      // Filter out any failed note processing
      const validNoteRecords = noteRecords.filter((note): note is NoteStore => note !== null)
      
      if (validNoteRecords.length === 0) {
        setNotes([])
        return
      }

      const processedNotes = validNoteRecords.map(note => linkNoteWithAsset(note))
      setNotes(processedNotes)
      
      // Reload assets to reflect any newly added tokens
      await loadAssets(true)
    } catch (error) {
      console.error("Error fetching notes:", error)
      setError("Failed to fetch notes. Please try again.")
      setNotes([])
    } finally {
      setIsLoading(false)
    }
  }, [kernelAccount, pxe, showNotes, accountTokenService, loadAssets, linkNoteWithAsset])

  // Load initial assets if needed
  useEffect(() => {
    const loadInitialAssets = async () => {
      if (!accountTokenService || !assets || assets.length === 0) {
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
  }, [accountTokenService])

  // Initial notes fetch or refetch when needed
  useEffect(() => {
    if (shouldRefetch && kernelAccount && accountTokenService) {
      fetchNotes().catch(error => {
        console.error("Error in notes fetch:", error)
        setError("Failed to fetch notes. Please try refreshing.")
        setNotes([])
      })
      setShouldRefetch(false)
    }
  }, [kernelAccount, accountTokenService, assets, fetchNotes, shouldRefetch])

  const handleSwitchAccount = async (newAccountIndex: number) => {
    if (!AccountStorage.getCurrentAccount()) return

    try {
      setNotes([])
      setError(null)
      setIsLoading(true)
      
      await switchAccount(newAccountIndex)
      await loadAssets()
      setShouldRefetch(true)
    } catch (error) {
      console.error("Error switching account:", error)
      setError("Failed to switch account. Please try again.")
    } finally {
      setIsLoading(false)
      setAccountSwitchModalOpen(false)
    }
  }

  const handleRefresh = useCallback(() => {
    setShouldRefetch(true)
  }, [])

  if (!pxe) {
    return (
      <div className="w-full max-w-7xl mx-auto px-4 py-6 text-center dark:text-white">
        Loading PXE service...
      </div>
    )
  }

  if (!accountTokenService) {
    return (
      <div className="w-full max-w-7xl mx-auto px-4 py-6 text-center dark:text-white">
        Loading account service...
      </div>
    )
  }

  if (error) {
    return (
      <div className="w-full max-w-7xl mx-auto px-4 py-6 text-center text-red-500 dark:text-red-400">
        Error: {error}
      </div>
    )
  }

  return (
    <div id="note-discovery-container" className="w-full min-h-screen px-4 py-6 bg-white dark:bg-gray-900">
      <div className="max-w-7xl mx-auto">
        <div className="flex justify-between items-center mb-6">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Assets</h1>
            {kernelAccount && (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Account: {kernelAccount.getAddress().toString().slice(0, 6)}...{kernelAccount.getAddress().toString().slice(-4)}
              </p>
            )}
          </div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Notes</h1>
          <div className="flex gap-2">
            <button
              onClick={() => setAccountSwitchModalOpen(true)}
              className="px-4 py-2 bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg transition-colors"
            >
              Switch Account
            </button>
          </div>
        </div>

        <AccountsManager
          opened={accountSwitchModalOpen}
          onClose={() => setAccountSwitchModalOpen(false)}
          onSwitch={handleSwitchAccount}
          onAddAccount={() => {
            setAccountSwitchModalOpen(false)
            setAccountCreateModalOpen(true)
          }}
          onDeleteAccount={async () => {}}
        />

        <AccountCreate
          opened={accountCreateModalOpen}
          onClose={() => setAccountCreateModalOpen(false)}
        />

        <button
          onClick={handleRefresh}
          disabled={isLoading}
          className={`
            px-4 py-2 rounded-lg font-medium transition-all duration-200 ease-in-out
            flex items-center gap-2 mb-6
            ${
              isLoading
                ? "bg-purple-100 dark:bg-blue-600/30 text-purple-400 dark:text-blue-300 cursor-not-allowed"
                : "text-purple-600 bg-purple-50 hover:bg-purple-100 dark:text-white dark:bg-blue-600 dark:hover:bg-blue-700"
            }
          `}
        >
          <svg
            className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`}
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          Refresh Notes
        </button>

        {notes.length === 0 && !isLoading ? (
          <div className="text-center py-8 text-gray-600 dark:text-gray-400">
            No notes found. Click refresh to check for new notes.
          </div>
        ) : (
          <div className="space-y-8">
            {/* Known Notes Section */}
            <div>
              <h2 className="text-xl font-semibold text-gray-800 dark:text-white mb-4">Known Notes</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {isLoading
                  ? Array(3).fill(0).map((_, i) => (
                      <div key={i} className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-4 border border-gray-200 dark:border-gray-700">
                        <div className="animate-pulse flex space-x-4">
                          <div className="rounded-full bg-gray-300 dark:bg-gray-700 h-12 w-12"></div>
                          <div className="flex-1 space-y-4 py-1">
                            <div className="h-4 bg-gray-300 dark:bg-gray-700 rounded w-3/4"></div>
                            <div className="space-y-2">
                              <div className="h-4 bg-gray-300 dark:bg-gray-700 rounded"></div>
                              <div className="h-4 bg-gray-300 dark:bg-gray-700 rounded w-5/6"></div>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))
                  : notes
                      .filter(note => note.tokenName !== "Unknown Token")
                      .map((note, index) => (
                        <NoteCard key={index} note={note} />
                      ))}
              </div>
              {!isLoading && notes.filter(note => note.tokenName !== "Unknown Token").length === 0 && (
                <div className="text-center py-4 text-gray-600 dark:text-gray-400">
                  No known notes found.
                </div>
              )}
            </div>

            {/* Unknown Notes Section */}
            <div>
              <h2 className="text-xl font-semibold text-gray-800 dark:text-white mb-4">Unknown Notes</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {isLoading
                  ? Array(3).fill(0).map((_, i) => (
                      <div key={i} className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-4 border border-gray-200 dark:border-gray-700">
                        <div className="animate-pulse flex space-x-4">
                          <div className="rounded-full bg-gray-300 dark:bg-gray-700 h-12 w-12"></div>
                          <div className="flex-1 space-y-4 py-1">
                            <div className="h-4 bg-gray-300 dark:bg-gray-700 rounded w-3/4"></div>
                            <div className="space-y-2">
                              <div className="h-4 bg-gray-300 dark:bg-gray-700 rounded"></div>
                              <div className="h-4 bg-gray-300 dark:bg-gray-700 rounded w-5/6"></div>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))
                  : notes
                      .filter(note => note.tokenName === "Unknown Token")
                      .map((note, index) => (
                        <NoteCard key={index} note={note} />
                      ))}
              </div>
              {!isLoading && notes.filter(note => note.tokenName === "Unknown Token").length === 0 && (
                <div className="text-center py-4 text-gray-600 dark:text-gray-400">
                  No unknown notes found.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

