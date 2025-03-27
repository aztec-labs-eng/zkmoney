import { useEffect, useState } from "react"
import { TransactionToast } from "./TransactionToast"
import { TransactionQueueService, TransactionQueueItem } from "../backend/services/TransactionQueueService"

interface TransactionToastComponentProps {
  transactionQueueService: TransactionQueueService
}

export function TransactionToastContainer({ transactionQueueService }: TransactionToastComponentProps) {
  const [queue, setQueue] = useState<TransactionQueueItem[]>([])
  const [visibleToasts, setVisibleToasts] = useState<string[]>([])

  useEffect(() => {
    const handleQueueUpdate = (updatedQueue: TransactionQueueItem[]) => {
      setQueue(updatedQueue)

      // Ensure we don't have duplicate IDs in visibleToasts
      setVisibleToasts(prev => {
        const newVisibleToasts = [...prev];
        
        // Add new items to visibleToasts if they're not already there
        updatedQueue.forEach(item => {
          if (!newVisibleToasts.includes(item.id)) {
            newVisibleToasts.push(item.id)
          }
        })
        
        // Remove toasts that are no longer in the queue
        const filteredVisibleToasts = newVisibleToasts.filter(id => 
          updatedQueue.some(item => item.id === id)
        )
        
        return filteredVisibleToasts
      })
    }

    // Get initial queue
    const initialQueue = transactionQueueService.getQueue()
    if (initialQueue.length > 0) {
      handleQueueUpdate(initialQueue)
    }

    transactionQueueService.on("queueUpdated", handleQueueUpdate)

    return () => {
      transactionQueueService.off("queueUpdated", handleQueueUpdate)
    }
  }, [transactionQueueService])

  const handleClose = (id: string) => {
    setVisibleToasts(prev => prev.filter(toastId => toastId !== id))

    //if its completed or failed, remove it from the queue after a delay
    const item = queue.find(item => item.id === id)
    if (item && (item.status === "success" || item.status === "failed")) {
      setTimeout(() => {
        transactionQueueService.removeFromQueue(id)
      }, 500)
    }
  }

  return(
    <div className="fixed bottom-4 right-4 z-50 flex flex-col-reverse gap-2 max-h-[80vh] overflow-y-auto">
      {visibleToasts.map(id => {
        const transaction = queue.find(item => item.id === id)
        if (!transaction) {
          return null
        }
        
        return (
          <TransactionToast 
            key={id}
            transaction={transaction}
            onClose={() => handleClose(id)}
          />
        )
      })}
    </div>
  )
}