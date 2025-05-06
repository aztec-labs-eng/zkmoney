import { useState, useEffect } from "react"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { PayToEmailService } from "@obsidion/kernel"

export const usePayToEmail = (wait?: boolean) => {
  const { kernelAccount } = useAccountContext()
  const { pxe, aztecNode } = useNetworkContext()
  const [payToEmailService, setPayToEmailService] = useState<PayToEmailService | null>(null)

  useEffect(() => {
    const initPayToEmailService = async () => {
      if (!pxe || !kernelAccount || wait || !aztecNode) return

      try {
        // Initialize the PayToEmailService with the user's wallet
        const service = new PayToEmailService(kernelAccount, aztecNode, pxe)
        
        // Set a small delay to ensure any internal setup is complete
        // This helps prevent issues with PXE contract registration
        await new Promise(resolve => setTimeout(resolve, 100))
        
        setPayToEmailService(service)
      } catch (error) {
        console.error("Error initializing pay-to-email service", error)
      }
    }

    initPayToEmailService()
  }, [pxe, kernelAccount, wait])

  return { payToEmailService }
} 