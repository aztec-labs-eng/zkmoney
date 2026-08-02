import {
  Card,
  ComingSoonPill,
  HomeQuickActionsRow,
  LiquidGlassPill,
  TitleGradientText,
  TopNavBar,
} from "@obsidion/web-ds"
import { useBalance } from "@obsidion/front-core"
import { useNavigate } from "react-router-dom"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { useTagPresentationPending } from "../../features/onboarding/webRegistration"
import { useSipaDeposits } from "../../features/deposit/useSipaDeposits"

/**
 * Home tab. Reached only with a claimed identity (App.tsx gate). Balance comes
 * from the shared front-core asset layer (same as mobile); the SIPA sync loop
 * runs here while the tab is open and refreshes that layer when a deposit is
 * claimed. Sending via payment link is live.
 */
export function HomeScreen() {
  const navigate = useNavigate()
  const identity = loadWalletIdentity()
  // Until the boot detection settles a pending registration, the tag renders as
  // claiming-in-progress — never as settled ownership of a name that may be lost.
  const claiming = useTagPresentationPending()
  const { boldBalance, boldAsset } = useBalance()
  useSipaDeposits()
  return (
    <>
      <TopNavBar
        title="zk.money"
        trailing={
          identity && (
            <LiquidGlassPill
              label={claiming ? `@${identity.handle} · claiming…` : `@${identity.handle}`}
              labelFontSize={13}
              horizontalPadding={12}
              verticalPadding={6}
            />
          )
        }
      />

      <section style={{ textAlign: "center", padding: "28px 0 20px" }}>
        <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 6 }}>
          Total balance
        </div>
        <TitleGradientText size={44} weight={700}>
          {boldBalance}
        </TitleGradientText>
        {boldAsset && (
          <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 4 }}>
            {boldAsset.symbol}
          </div>
        )}
      </section>

      <HomeQuickActionsRow
        actions={[
          { title: "Send", icon: "send", onClick: () => navigate("/links/new") },
          { title: "Request", icon: "receive", disabled: true },
          { title: "Add funds", icon: "arrow-down-circle", onClick: () => navigate("/receive") },
          { title: "Contacts", icon: "person", onClick: () => navigate("/contacts") },
          { title: "Withdraw", icon: "arrow-up-circle", onClick: () => navigate("/withdraw") },
        ]}
      />

      <section style={{ marginTop: 28 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 10,
          }}
        >
          <span style={{ fontWeight: 700 }}>Recent activity</span>
          <ComingSoonPill />
        </div>
        <Card>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            No activity yet — send your first payment link to get started.
          </div>
        </Card>
      </section>
    </>
  )
}
