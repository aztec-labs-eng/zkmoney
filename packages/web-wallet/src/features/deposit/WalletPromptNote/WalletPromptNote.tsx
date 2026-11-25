import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/deposit/WalletPromptNote/WalletPromptNote.copy"
import { TextLink } from "@obsidion/web-ds"

/** The stall note under a sheet's wallet stage, with the way back to its form. */
export function WalletPromptNote({
  walletName,
  onCancel,
}: {
  walletName?: string | null
  onCancel?: () => void
}) {
  return (
    <p className="ww-sheet__note" role="status" data-testid="wallet-prompt-stall">
      {fmt(copy.stalled, { wallet: walletName ?? copy.yourWallet })}
      {onCancel && (
        <>
          {" "}
          <TextLink onClick={onCancel} inline>
            {copy.cancel}
          </TextLink>
        </>
      )}
    </p>
  )
}
