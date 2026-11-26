import { useNavigate } from "react-router-dom"
import {
  FeatureCard,
  FeatureCardRow,
  MenuList,
  MenuListRow,
  PageHeader,
  SectionHeader,
} from "@obsidion/web-ds"
import type { WalletAction } from "@obsidion/wallet-features/actionGate"
import { useActionGuard } from "@obsidion/wallet-features/flows/useActionGate"
import { useSession } from "../../../session/session"
import { useDemoMode } from "../../../dev/demoFlag"
import { useShellActions } from "../../../ui/AppShell/AppShell"
import { AppMarks } from "../../../ui/AppMarks/AppMarks"
import copy from "./PaymentsScreen.copy"
import styles from "./PaymentsScreen.module.css"

/** Every way to move funds, each leading into its existing flow. */
export function PaymentsScreen() {
  const navigate = useNavigate()
  const guard = useActionGuard(useSession(), useDemoMode().active())
  const { openReceive } = useShellActions()
  const open = (action: WalletAction, path: string) => () => guard(action, () => navigate(path))
  return (
    <div className={styles.page} data-testid="payments">
      <PageHeader title={copy.title} />
      <FeatureCardRow>
        <FeatureCard
          title={copy.apps.title}
          body={copy.apps.body}
          art={<AppMarks />}
          onClick={open("withdraw", "/withdraw")}
        />
        <FeatureCard
          title={copy.link.title}
          body={copy.link.body}
          action={{ label: copy.link.action, onClick: open("link", "/links/new") }}
        />
      </FeatureCardRow>
      <section className={styles.section}>
        <SectionHeader title={copy.moveFunds} />
        <MenuList ariaLabel={copy.moveFunds}>
          <MenuListRow
            icon="arrow-down-line"
            title={copy.deposit.title}
            subtitle={copy.deposit.subtitle}
            onClick={open("deposit", "/deposit")}
          />
          <MenuListRow
            icon="arrow-right-up-line"
            title={copy.send.title}
            subtitle={copy.send.subtitle}
            onClick={open("send", "/send")}
          />
          <MenuListRow
            icon="qr-code-line"
            title={copy.receive.title}
            subtitle={copy.receive.subtitle}
            onClick={() => openReceive()}
          />
          <MenuListRow
            icon="arrow-left-down-line"
            title={copy.request.title}
            subtitle={copy.request.subtitle}
            onClick={open("receive", "/receive")}
          />
          <MenuListRow
            icon="expand-right-line"
            title={copy.withdraw.title}
            subtitle={copy.withdraw.subtitle}
            onClick={open("withdraw", "/withdraw")}
          />
        </MenuList>
      </section>
    </div>
  )
}
