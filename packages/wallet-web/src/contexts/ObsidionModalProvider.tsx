import { ReactNode } from "react"
import { AccountCreateModalProvider, PaymentLinkProvider } from "./"

/**
 * ObsidionCoreProvider wraps the core infrastructure providers needed for the Obsidion application:
 * - AccountCreateModalProvider: Manages PXE, Aztec node, and network connections
 * - PaymentLinkProvider: Manages contract services and interactions
 */
export const ObsidionModalProvider = ({ children }: { children: ReactNode }) => {
  return (
    <>
      <AccountCreateModalProvider>
        <PaymentLinkProvider>{children}</PaymentLinkProvider>
      </AccountCreateModalProvider>
    </>
  )
}
