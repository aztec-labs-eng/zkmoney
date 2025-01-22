import { useEffect, useRef } from "react"
import { AztecAddress } from "@aztec/circuits.js"
import { NoteStore, Account } from "src/types"
import { PXE } from "@aztec/aztec.js"
import { IncomingNotesFilter } from "@aztec/circuit-types"

export function useNotePolling(
  pxe: PXE,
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
