import { useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  FeatureCard,
  FeatureCardRow,
  MenuList,
  MenuListRow,
  PageHeader,
  Section,
  SectionHeader,
} from "@obsidion/web-ds"
import type { WalletAction } from "@obsidion/wallet-features/actionGate"
import { useActionState, useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { useSession } from "../../../session/session"
import { useDemoMode } from "../../../dev/demoFlag"
import { AppMarks } from "../../parts/AppMarks/AppMarks"
import { PAYMENTS_PATH } from "../../shell/navPaths"
import { useActivationFirst } from "../../shell/useActivationFirst"
import { useOpenDeposit } from "../../registration/useOpenDeposit"
import { NEW_LINK_PATH, newLinkOpenedFrom } from "../../paylink/NewLinkScreen/NewLinkScreen"
import { WithdrawFlow } from "../../withdraw/WithdrawFlow/WithdrawFlow"
import { useBridgeOutRoutes } from "../../withdraw/useWithdrawChains"
import copy from "./PaymentsScreen.copy"
import styles from "./PaymentsScreen.module.css"

/** Every way to move funds, each leading into its existing flow. */
export function PaymentsScreen() {
  const navigate = useNavigate()
  const session = useSession()
  const demo = useDemoMode().active()
  const guard = useScreenFlow(
    {
      state: useActionState(session, demo),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  const open = (action: WalletAction, path: string) => () => guard(action, () => navigate(path))
  const activationFirst = useActivationFirst()
  const openDeposit = useOpenDeposit()
  // "Send to an app, card or wallet" opens the withdrawal over this page. When withdrawing waits on
  // something first (a refund, a move, a backup, a tag), the route's gate says what.
  const withdrawOpen = useActionVerdict(session, "withdraw", demo) === "open"
  const bridge = useBridgeOutRoutes()
  const [bridging, setBridging] = useState(false)
  const openBridge = () =>
    guard("withdraw", () => (withdrawOpen ? setBridging(true) : navigate("/withdraw/bridge")))
  return (
    <div className={styles.page} data-testid="payments">
      <PageHeader title={copy.title} />
      <FeatureCardRow>
        <FeatureCard
          title={copy.apps.title}
          body={copy.apps.body}
          art={<AppMarks />}
          onClick={openBridge}
        />
        <FeatureCard
          title={copy.link.title}
          body={copy.link.body}
          action={{
            label: copy.link.action,
            onClick: () =>
              guard("link", () => navigate(NEW_LINK_PATH, newLinkOpenedFrom(PAYMENTS_PATH))),
          }}
        />
      </FeatureCardRow>
      <Section>
        <SectionHeader title={copy.otherTypes} />
        <MenuList ariaLabel={copy.otherTypes}>
          <MenuListRow
            iconTone="brand"
            icon="arrow-down-line"
            title={copy.deposit.title}
            subtitle={copy.deposit.subtitle}
            onClick={() => guard("deposit", () => openDeposit())}
          />
          <MenuListRow
            iconTone="brand"
            icon="arrow-right-up-line"
            title={copy.send.title}
            subtitle={copy.send.subtitle}
            onClick={open("send", "/send")}
          />
          <MenuListRow
            iconTone="brand"
            icon="arrow-left-down-line"
            title={copy.request.title}
            subtitle={copy.request.subtitle}
            onClick={() => activationFirst(open("receive", "/receive"))}
          />
          <MenuListRow
            iconTone="brand"
            icon="expand-right-line"
            title={copy.withdraw.title}
            subtitle={copy.withdraw.subtitle}
            onClick={open("withdraw", "/withdraw")}
          />
        </MenuList>
      </Section>
      {bridging && bridge.routesKnown && (
        <WithdrawFlow
          entry={bridge.bridgeEntry}
          routes={bridge.routes}
          l1ChainId={session.page.config.l1ChainId}
          onClose={() => setBridging(false)}
        />
      )}
    </div>
  )
}
