import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { useStore } from "@obsidion/front-core/react"
import { SheetShell } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../../../ui/format"
import { formatDepositDue } from "@obsidion/wallet-features/registration/depositAmounts"
import { reportBlockAction } from "@obsidion/wallet-features/flows/backupPasskey/backupFunnel"
import type { BackupScreenProps } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/LowBalanceScreen/LowBalanceScreen.copy"

/** B1 when a short balance is all that holds the add: what the add takes, and where to deposit. */
export function LowBalanceScreen({ screen, actions }: BackupScreenProps<"lowBalance">) {
  const session = useSession()
  const hidden = useStore(session.device, (s) => s.hideBalances)
  const have = hidden ? HIDDEN_BALANCE : usdAtomicFloor(screen.have)
  return (
    <SheetShell
      hero="warning"
      title={copy.title}
      lead={fmt(copy.lead, { need: formatDepositDue(screen.need, DEFAULT_DECIMALS), have })}
      {...(actions.act && {
        primary: {
          label: copy.deposit,
          onClick: () => {
            reportBlockAction(session.page.platform.telemetry, "balance", "deposit")
            actions.act?.("deposit")
          },
          testId: "backup-deposit",
        },
      })}
      // Never pressable: the add's first screen replaces this sheet once the balance covers it.
      secondary={{ label: copy.add, onClick: () => undefined, disabled: true }}
    />
  )
}
