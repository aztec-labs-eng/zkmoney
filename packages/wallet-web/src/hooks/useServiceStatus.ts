import { useEffect } from "react"
import { EventEmitter } from "eventemitter3"
import { TransactionQueueService } from "../backend/services/TransactionQueueService"

/**
 * Hook to subscribe to status events from a service that extends EventEmitter
 * @param service The service instance that emits status events
 * @param queueId The transaction queue ID to update
 */
export function useServiceStatus<T extends EventEmitter>(
  service: T | null | undefined,
  queueId: string | null | undefined
): void {
  useEffect(() => {
    // Skip if service or queueId is missing
    if (!service || !queueId) return

    const queueService = TransactionQueueService.getInstance()
    
    // Event handler for status events
    const statusHandler = (
      stage: string, 
      progress: number, 
      txHash?: string
    ) => {
      queueService.updateStatus(queueId, stage as any, progress, undefined, txHash)
    }
    
    // Subscribe to status events
    service.on("status", statusHandler)
    
    // Cleanup: unsubscribe when component unmounts or dependencies change
    return () => {
      service.off("status", statusHandler)
    }
  }, [service, queueId])
} 