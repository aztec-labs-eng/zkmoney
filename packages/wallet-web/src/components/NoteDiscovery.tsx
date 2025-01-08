"use client"

import { useEffect, useState, useCallback, useRef } from "react"
import { useAssetContext, useAccountContext } from "src/contexts"
import { AccountSwitch } from "./modals/AccountSwitch";
import { AztecAddress, CompleteAddress } from "@aztec/circuits.js";
import { useConfigContext } from "src/contexts";
import { IncomingNotesFilter } from "@aztec/circuit-types";
import { UniqueNote } from "@aztec/aztec.js";
import ethLogo from "src/assets/eth.png";
import { useAdvancedSettingsContext } from "src/contexts/AdvancedSettingsContext"

//add ability to specifiy the block number you want to get notes from



interface PlainNote {
  contractAddress: string
  storageSlot: string
  noteTypeId: string
  txHash: string
  nonce: string
  items: string[]
}

interface ProcessedNote {
  header: {
    contract_address: string
    storage_slot: string
    note_hash_counter: number
    nonce: string
  }
  value: string
  owner: string
  randomness: string
}

interface NoteRecord {
    owner: string;
    note: PlainNote;
    blockNumber: number;
  }

interface NoteStore {
  owner: string
  note: PlainNote
  blockNumber: number
  processedNote?: ProcessedNote
  tokenName?: string
  tokenSymbol?: string
  tokenDecimals?: number
  tokenPrice?: number
  tokenLogo?: string
}

type Account = {
	name: string;
	address: string;
};

function useNotePolling(
  pxe: any,
  account: Account | null,
  onNewNote: (note: NoteStore) => void,
  enabled: boolean,
) {
  const processedNoteHashes = useRef(new Set<string>())
  const isPolling = useRef(false)

  useEffect(() => {
    if (!enabled || !account || !pxe || isPolling.current) {
      return
    }

    isPolling.current = true
    let intervalId: NodeJS.Timeout

    const checkForNewNotes = async () => {
      try {
        const filter: IncomingNotesFilter = {
          owner: AztecAddress.fromString(account.address),
        }
        
        const newNotes = await pxe.getIncomingNotes(filter)
        if (!newNotes) return

        for (const note of newNotes) {
          const txHash = note.txHash.toString()
          if (processedNoteHashes.current.has(txHash)) continue

          const blockNumber = await pxe.getBlockNumber()
          const noteRecord: NoteStore = {
            owner: account.address,
            note: {
              contractAddress: note.contractAddress.toString(),
              storageSlot: note.storageSlot.toString(),
              noteTypeId: note.noteTypeId.toString(),
              txHash,
              nonce: note.nonce.toString(),
              items: note.note?.items.map((item: any) => item.toString()) || [],
            },
            blockNumber: blockNumber ?? 0,
          }

          processedNoteHashes.current.add(txHash)
          onNewNote(noteRecord)
        }
      } catch (err) {
        console.error("Error in checkForNewNotes:", err)
      }
    }

    // Initial check
    checkForNewNotes()
    // Set up interval
    intervalId = setInterval(checkForNewNotes, 10000)
    
    return () => {
      isPolling.current = false
      clearInterval(intervalId)
    }
  }, [pxe, account, onNewNote, enabled])

  // Clear processed hashes when account changes
  useEffect(() => {
    if (account) {
      processedNoteHashes.current.clear()
    }
  }, [account?.address])
}

export function NoteDiscovery() {
  
  const { assets, loadAssets, accountTokenService } = useAssetContext()
  const { accountStorage, kernelAccount, switchAccount } = useAccountContext()
  const [notes, setNotes] = useState<NoteStore[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [accountSwitchModalOpen, setAccountSwitchModalOpen] = useState<boolean>(false)
  const [account, setAccount] = useState<Account | null>(null)
  const { pxe } = useConfigContext()
  const { showNotes } = useAdvancedSettingsContext()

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

  // Use the polling hook
  useNotePolling(pxe, account, handleNewNote, showNotes)

  const processPlainNote = useCallback((plainNote: PlainNote, decimals: number = 0): ProcessedNote => {
    const items = plainNote.items || []
    
    let value = "N/A"
    if (items[0]) {
      const rawValue = BigInt(items[0])
      const divisor = BigInt(10 ** decimals)
      const trueValue = rawValue / divisor
      value = truncateMiddle(trueValue.toString())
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
    if (!account || !pxe) return;

    setIsLoading(true)
    try {
      const filter: IncomingNotesFilter = {
        owner: AztecAddress.fromString(account.address),
      };
      const newNotes = await pxe.getIncomingNotes(filter);

      if (!newNotes) {
        setNotes([])
        return;
      }

      const noteRecords: NoteStore[] = []
      
      for (const note of newNotes) {
        const blockNumber = await pxe.getBlockNumber();
        const noteRecord: NoteStore = {
          owner: account.address,
          note: convertUniqueNoteToPlainObject(note),
          blockNumber: blockNumber ?? 0,
        };
        noteRecords.push(noteRecord)
      }

      // Process all notes at once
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

  // Separate effect for loading assets
  useEffect(() => {
    const loadInitialAssets = async () => {
      if (!accountTokenService || !assets || assets.length === 0) {
        await loadAssets()
      }
    }
    loadInitialAssets()
  }, [accountTokenService])

  // Effect for initial note fetch
  useEffect(() => {
    if (!account || !accountTokenService || !assets || assets.length === 0) return
    if (account && accountTokenService && assets?.length > 0) {
      fetchNotes()
    }
  }, [account, accountTokenService, assets, fetchNotes])

  useEffect(() => {
    console.log("=== Account Effect ===")
    if (!accountStorage) {
      console.log("No account storage available")
      return
    }

    const currentAccount = accountStorage.getCurrentAccount()
    console.log("Current account from storage:", currentAccount)
    
    if (!currentAccount) {
      console.log("No current account found")
      return
    }

    const address = CompleteAddress.fromString(
      currentAccount.address
    ).address.toString()
    
    console.log("Setting account with address:", address)
    setAccount({
      name: currentAccount.name,
      address,
    })
  }, [accountStorage, kernelAccount])

  function convertUniqueNoteToPlainObject(uniqueNote: UniqueNote): PlainNote {
    return {
      contractAddress: uniqueNote.contractAddress.toString(),
      storageSlot: uniqueNote.storageSlot.toString(),
      noteTypeId: uniqueNote.noteTypeId.toString(),
      txHash: uniqueNote.txHash.toString(),
      nonce: uniqueNote.nonce.toString(),
      items: uniqueNote.note?.items.map((item) => item.toString()) || [], // Ensure items is serialized as an array
    };
  }

  

  const truncateMiddle = (str: string, maxLength: number = 25) => {
    if (str.length <= maxLength) return str
    const start = str.slice(0, 13)
    const end = str.slice(-10)
    return `${start}...${end}`
  }

  //handle account switch
  const handleSwitchAccount = async (newAccountIndex: number) => {
    if (!accountStorage) return;

    try {
      // Call the switchAccount function from context
      await switchAccount(newAccountIndex);
      
      // Get the new account after switching
      const newAccount = accountStorage.getCurrentAccount();
      if (newAccount) {
        const address = CompleteAddress.fromString(
          newAccount.address
        ).address.toString();
        
        // Update local state
        setAccount({
          name: newAccount.name,
          address,
        });
        
        // Clear existing notes and reload data
        setNotes([]);
        await loadAssets();
        await fetchNotes();
      }
    } catch (error) {
      console.error("Error switching account:", error);
    } finally {
      setAccountSwitchModalOpen(false);
    }
  }

 

  if (!accountTokenService) {
    return <div className="text-center py-4">Loading account service...</div>
  }

  return (
	<>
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
          className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-opacity-50 transition-colors duration-200 flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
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
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {isLoading
          ? Array(3)
              .fill(0)
              .map((_, i) => (
                <div
                  key={i}
                  className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-4 border border-gray-200 dark:border-gray-700"
                >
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
              <div
                key={index}
                className="bg-white dark:bg-gray-800 rounded-lg p-4 mb-4 shadow-sm border border-gray-200 dark:border-gray-700 w-full"
              >
                <div className="flex flex-col gap-4">
                  {/* Asset Header */}
                  <div className="flex items-center gap-2">
                    {note.tokenLogo !== "" && (
                      <img src={note.tokenLogo} alt="logo" className="w-8 h-8" />
                    )}
                    <div>
                      <p className="font-medium text-gray-800 dark:text-gray-200">
                        {note.tokenName}
                      </p>
                    </div>
                  </div>

                  {/* Balance Section */}
                  <div className="flex flex-col gap-3">
                    <div className="flex gap-2 justify-between">
                      <div className="flex flex-col">
                        <p className="text-sm text-primary/80 font-semibold dark:text-white">
							{note.processedNote?.value}
							
                        </p>
                        <p className="text-[10px] text-gray-400">
                          	{note.processedNote?.value}{" "}
                          {note.tokenSymbol}
                        </p>
						<p className="text-[10px] text-gray-400">
							{truncateMiddle(note.owner)}
						</p>
						<p className="text-[10px] text-gray-400">
							{note.blockNumber}
						</p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ))}
	  <AccountSwitch
        opened={accountSwitchModalOpen}
        onClose={() => setAccountSwitchModalOpen(false)}
      />
      </div>
  </>
  )
}