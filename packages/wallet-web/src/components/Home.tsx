import { useEffect, useRef } from "react"
import { AccountDisplay } from "./Account"
import { Balance } from "./Balances"
import { Banner } from "./Banner"
import { useAccountContext } from "../contexts/useAccountContext"
import { useAccountModal } from "../contexts/useAccountModalContext"
import { useNetworkContext } from "src/contexts"

export function Home() {
  const { accountExists } = useAccountContext()
  const { showAccountCreateModal } = useAccountModal()
  const hasCheckedAccount = useRef(false)
  const { isPXESynched } = useNetworkContext()

  // Show account creation modal when Home is mounted if user has no account
  useEffect(() => {
    if (!isPXESynched) {
      return
    }

    // Skip if still initializing
    if (accountExists === undefined) {
      return
    }

    // Only check once after initialization
    if (!hasCheckedAccount.current) {
      hasCheckedAccount.current = true

      // If no account exists, show the modal with a small delay
      // to ensure the Home component is fully rendered
      if (accountExists === false) {
        const timer = setTimeout(() => {
          showAccountCreateModal()
        }, 300)

        return () => clearTimeout(timer)
      }
    }
  }, [accountExists, showAccountCreateModal])

  return (
    <>
      {/* <Banner message="The Aztec Testnet is congested right now. Your transactions may take longer or may be dropped." /> */}
      <AccountDisplay />
      <Balance />
    </>
  )
}
