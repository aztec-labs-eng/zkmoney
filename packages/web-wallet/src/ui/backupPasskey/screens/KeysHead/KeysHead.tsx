import { GradientText, Icon } from "@obsidion/web-ds"
import { AccountProtection } from "../../AccountProtection/AccountProtection"
import copy from "@obsidion/wallet-features/backupPasskey/screens/KeysScreen/KeysScreen.copy"

/** The sheet's title and the account's protection, which this browser's record already tells. */
export function KeysHead({ passkeys }: { passkeys?: number }) {
  return (
    <>
      <div className="ww-passkeys__head">
        <span className="ww-deposit__connect-icon">
          <Icon name="passkey" size={24} color="#fff" />
        </span>
        <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
          {copy.title}
        </GradientText>
      </div>
      <AccountProtection {...(passkeys !== undefined && { passkeys })} />
    </>
  )
}
