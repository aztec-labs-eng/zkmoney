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
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { useSession } from "../../../session/session"
import { useDemoMode } from "../../../dev/demoFlag"
import { AppMarks } from "../../parts/AppMarks/AppMarks"
import { PAYMENTS_PATH } from "../../shell/navPaths"
import { useActivationFirst } from "../../shell/useActivationFirst"
import { NEW_LINK_PATH, newLinkOpenedFrom } from "../../paylink/NewLinkScreen/NewLinkScreen"
import copy from "./PaymentsScreen.copy"
import styles from "./PaymentsScreen.module.css"

/** Every way to move funds, each leading into its existing flow. */
export function PaymentsScreen() {
  const navigate = useNavigate()
  const session = useSession()
  const guard = useScreenFlow(
    {
      state: useActionState(session, useDemoMode().active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  const open = (action: WalletAction, path: string) => () => guard(action, () => navigate(path))
  const activationFirst = useActivationFirst()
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
            onClick={open("deposit", "/deposit")}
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
    </div>
  )
}
