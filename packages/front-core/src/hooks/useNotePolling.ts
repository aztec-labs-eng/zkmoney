import { useEffect, useRef } from "react"
import { NoteStore, Account } from "src/types"
// import { NotesFilter } from "@aztec/stdlib/note"
import { compAddrToAztecAddr } from "src/utils"

export function useNotePolling(
  pxe: any,
  account: Account | null,
  onNewNote: (note: NoteStore) => void,
  enabled: boolean,
) {
  const processedNoteHashes = useRef(new Set<string>())
  const isPolling = useRef(false)

  /// Temp disabled cuz now note filter requires a specific contract address, which is no longer optional

  // useEffect(() => {
  //   if (!enabled || !account || !pxe || isPolling.current) {
  //     return
  //   }

  //   isPolling.current = true
  //   let intervalId: NodeJS.Timeout

  //   const checkForNewNotes = async () => {
  //     try {
  //       const address = await compAddrToAztecAddr(account.completeAddress)
  //       const filter: NotesFilter = {
  //         recipient: address,
  //       }

  //       const newNotes = await pxe.getNotes(filter)
  //       if (!newNotes) return

  //       for (const note of newNotes) {
  //         const txHash = note.txHash.toString()
  //         if (processedNoteHashes.current.has(txHash)) continue

  //         const blockNumber = await pxe.getBlockNumber()
  //         const noteRecord: NoteStore = {
  //           owner: address.toString(),
  //           note: {
  //             contractAddress: note.contractAddress.toString(),
  //             storageSlot: note.storageSlot.toString(),
  //             recipient: note.recipient.toString(),
  //             txHash,
  //             nonce: note.nonce.toString(),
  //             items: note.note?.items.map((item: any) => item.toString()) || [],
  //           },
  //           blockNumber: blockNumber ?? 0,
  //         }

  //         processedNoteHashes.current.add(txHash)
  //         onNewNote(noteRecord)
  //       }
  //     } catch (err) {
  //       console.error("Error in checkForNewNotes:", err)
  //     }
  //   }

  //   // Initial check
  //   checkForNewNotes()
  //   // Set up interval
  //   intervalId = setInterval(checkForNewNotes, 10000)

  //   return () => {
  //     isPolling.current = false
  //     clearInterval(intervalId)
  //   }
  // }, [pxe, account, onNewNote, enabled])

  // Clear processed hashes when account changes
  useEffect(() => {
    if (account) {
      processedNoteHashes.current.clear()
    }
  }, [account?.completeAddress])
}
