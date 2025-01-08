"use client"

import React, { useEffect, useState, useCallback } from "react"
import { useAssetContext, useAccountContext, useConfigContext } from "src/contexts"
import { useAdvancedSettingsContext } from "src/contexts/AdvancedSettingsContext"
import { AccountSwitch } from "./modals/AccountSwitch"
import { AztecAddress, CompleteAddress } from "@aztec/circuits.js"
import { IncomingNotesFilter } from "@aztec/circuit-types"
import { UniqueNote } from "@aztec/aztec.js"
import { useNotePolling } from "../hooks/useNotePolling"
import { NoteCard } from "./NoteDiscovery/NoteCard"
import { NoteStore, Account, PlainNote } from "../types"

export function NoteDiscovery() {
  const { assets, loadAssets, accountTokenService } = useAssetContext()
  const { accountStorage, kernelAccount, switchAccount } = useAccountContext()
  const { pxe } = useConfigContext()
  const { showNotes } = useAdvancedSettingsContext()

  const [notes, setNotes] = useState<NoteStore[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [accountSwitchModalOpen, setAccountSwitchModalOpen] = useState<boolean>(false)
  const [account, setAccount] = useState<Account | null>(null)

  const linkNoteWithAsset = useCallback((note: NoteStore) => {
    const matchingAsset = assets?.find(
      (asset) => asset.address.toLowerCase() === note.note.contractAddress.toLowerCase(),
    )
    return {
      ...note,
      tokenName: matchingAsset?.name || "Unknown Token",
      tokenSymbol: matchingAsset?.symbol || "",
      tokenDecimals: matchingAsset?.decimals || 0,
      tokenLogo: matchingAsset?.logo || "",
    }
  }, [assets])

  const handleNewNote = useCallback((noteRecord: NoteStore) => {
    setNotes((prevNotes) => {
      const exists = prevNotes.some(
        (note) => note.note.txHash === noteRecord.note.txHash,
      )
      if (exists) return prevNotes

      const linkedNote = linkNoteWithAsset(noteRecord)
      return [...prevNotes, linkedNote]
    })
  }, [linkNoteWithAsset])

  useNotePolling(pxe, account, handleNewNote, showNotes)

  const processPlainNote = useCallback((plainNote: PlainNote, decimals: number = 0) => {
    const items = plainNote.items || []
    
    let value = "N/A"
    if (items[0]) {
      const rawValue = BigInt(items[0])
      const divisor = BigInt(10 ** decimals)
      const trueValue = rawValue / divisor
      value = trueValue.toString()
    }

    return {
      header: {
        contract_address: plainNote.contractAddress,
        storage_slot: plainNote.storageSlot,
        note_hash_counter: 0,
        nonce: plainNote.nonce,
      },
      value: value,
      owner: items[1] || "N/A",
      randomness: items[2] || "N/A",
    }
  }, [])

  const fetchNotes = useCallback(async () => {
    if (!account || !pxe) return

    setIsLoading(true)
    try {
      const filter: IncomingNotesFilter = {
        owner: AztecAddress.fromString(account.address),
      }
      const newNotes = await pxe.getIncomingNotes(filter)

      if (!newNotes) {
        setNotes([])
        return
      }

      const noteRecords: NoteStore[] = await Promise.all(
        newNotes.map(async (note: UniqueNote) => {
          const blockNumber = await pxe.getBlockNumber()
          return {
            owner: account.address,
            note: {
              contractAddress: note.contractAddress.toString(),
              storageSlot: note.storageSlot.toString(),
              noteTypeId: note.noteTypeId.toString(),
              txHash: note.txHash.toString(),
              nonce: note.nonce.toString(),
              items: note.note?.items.map((item) => item.toString()) || [],
            },
            blockNumber: blockNumber ?? 0,
          }
        })
      )

      const processedNotes = noteRecords.map(note => {
        const linkedNote = linkNoteWithAsset(note)
        return {
          ...linkedNote,
          processedNote: processPlainNote(linkedNote.note, linkedNote.tokenDecimals)
        }
      })

      setNotes(processedNotes)
    } catch (error) {
      console.error("Error fetching notes:", error)
    } finally {
      setIsLoading(false)
    }
  }, [account, pxe, linkNoteWithAsset, processPlainNote])

  useEffect(() => {
    const loadInitialAssets = async () => {
      if (!accountTokenService || !assets || assets.length === 0) {
        await loadAssets()
      }
    }
    loadInitialAssets()
  }, [accountTokenService, assets, loadAssets])

  useEffect(() => {
    if (!account || !accountTokenService || !assets || assets.length === 0) return
    fetchNotes()
  }, [account, accountTokenService, assets, fetchNotes])

  useEffect(() => {
    if (!accountStorage) return

    const currentAccount = accountStorage.getCurrentAccount()
    if (!currentAccount) return

    const address = CompleteAddress.fromString(
      currentAccount.address
    ).address.toString()
    
    setAccount({
      name: currentAccount.name,
      address,
    })
  }, [accountStorage, kernelAccount])

  const handleSwitchAccount = async (newAccountIndex: number) => {
    if (!accountStorage) return

    try {
      await switchAccount(newAccountIndex)
      
      const newAccount = accountStorage.getCurrentAccount()
      if (newAccount) {
        const address = CompleteAddress.fromString(
          newAccount.address
        ).address.toString()
        
        setAccount({
          name: newAccount.name,
          address,
        })
        
        setNotes([])
        await loadAssets()
        await fetchNotes()
      }
    } catch (error) {
      console.error("Error switching account:", error)
    } finally {
      setAccountSwitchModalOpen(false)
    }
  }

  if (!accountTokenService) {
    return <div className="text-center py-4">Loading account service...</div>
  }

  return (
    <div className="w-full max-w-7xl mx-auto px-4 py-6">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold dark:text-white">Assets</h1>
        <h1 className="text-2xl font-bold dark:text-white">Notes</h1>
        <button
          onClick={() => setAccountSwitchModalOpen(true)}
          className="px-4 py-2 bg-gray-800 text-white rounded-md hover:bg-gray-900 transition-colors"
        >
          Switch Account
        </button>
      </div>

      <button
        onClick={() => fetchNotes()}
        disabled={isLoading}
        className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-opacity-50 transition-colors duration-200 flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed mb-6"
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
          : notes.map((note, index) => (
              <NoteCard key={index} note={note} />
            ))}
      </div>

      <AccountSwitch
        opened={accountSwitchModalOpen}
        onClose={() => setAccountSwitchModalOpen(false)}
        onSwitch={handleSwitchAccount}
      />
    </div>
  )
}

