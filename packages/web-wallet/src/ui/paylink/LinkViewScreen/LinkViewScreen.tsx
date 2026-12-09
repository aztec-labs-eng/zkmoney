import { useMemo } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { WalletError } from "@obsidion/core/errors"
import {
  decodeLinkFragment,
  encodePaylinkInline,
  LinkKind,
  resolveShortPaylink,
} from "@obsidion/sdk"
import { Card, ScreenNavBar, Spinner } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { enteredIdentity } from "../../../session/account"
import { OnboardingLayout } from "../../parts/OnboardingLayout"
import { BootSplash } from "../../shell/PxeBoot/PxeBoot"
import { PaylinkVisitorScreen } from "../PaylinkVisitorScreen/PaylinkVisitorScreen"
import { openLinkPageFlow } from "@obsidion/wallet-features/flows/paylink/linkPageFlow"
import { usePolledChainSeconds } from "@obsidion/wallet-features/flows/paylink/usePolledChainSeconds"
import { withExpiry } from "@obsidion/wallet-features/paylink/claimWindow"
import { openShortLinkFlow } from "@obsidion/wallet-features/flows/shortLinkFlow"
import { useOpenSession, useSession } from "../../../session/session"
import { ReloadPrompt } from "../../shell/ReloadPrompt/ReloadPrompt"
import { useReloadAsked } from "@obsidion/wallet-features/flows/operations/useOperations"
import { useScreenFlow } from "../../parts/useScreenFlow"
import copy from "@obsidion/wallet-features/paylink/LinkViewScreen/LinkViewScreen.copy"

/**
 * `/link#fragment` for a paylink (a game's link is `LinkRoute`'s). A short link's fragment is looked up on chain first and replaced by the full
 * link, so everything past this point reads the full fragment.
 */
export function LinkViewScreen() {
  const session = useSession()
  const reload = useReloadAsked(session.page, useOpenSession())
  const location = useLocation()
  const fragment = location.hash.replace(/^#/, "")
  const short = useMemo(() => {
    const decoded = decodeLinkFragment(fragment)
    return decoded?.kind === LinkKind.Paylink ? decoded.seed : undefined
  }, [fragment])
  return (
    <>
      {short ? (
        <ShortLinkView key={fragment} seed={short} />
      ) : (
        <FullLinkView key={fragment} fragment={fragment} />
      )}
      {reload.asked && <ReloadPrompt onLater={reload.later} />}
    </>
  )
}

function ShortLinkView({ seed }: { seed: Uint8Array }) {
  const navigate = useNavigate()
  const session = useSession()
  const flow = useScreenFlow(
    { open: (fragment: string) => navigate(`/link#${fragment}`, { replace: true }) },
    (latest) =>
      openShortLinkFlow(
        {
          page: session.page,
          seed,
          needs: { wallet: session.wallet, contractService: session.contractService },
          find: async (linkSeed, _signal, { wallet, contractService }) => {
            const params = await resolveShortPaylink(
              { node: wallet.node, contractService },
              linkSeed,
            )
            return params && encodePaylinkInline(params)
          },
          refusal: (e) =>
            e instanceof WalletError && e.code === "paylink.otherVersion"
              ? errorMessage(e)
              : undefined,
        },
        latest,
      ),
  )
  const refused = useStore(flow.refused)

  if (!refused) return <BootSplash />
  return (
    <OnboardingLayout>
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <ScreenNavBar title={copy.title} onLeading={() => navigate("/")} />
        <Card style={{ marginTop: 24 }}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 12,
              padding: "18px 8px",
              color: "var(--text-secondary)",
              textAlign: "center",
            }}
          >
            {refused}
          </div>
        </Card>
      </div>
    </OnboardingLayout>
  )
}

/**
 * A full link. A signed-in browser claims on Home (ClaimLinkModal), the link's creator included — a
 * creator's recoveries live on the row's detail sheet. No account: the signup page with the amount
 * above it. A fragment that does not decode, or an email link while email-locked links are off,
 * stays here on its error card: nothing is stashed and no signup is offered.
 */
function FullLinkView({ fragment }: { fragment: string }) {
  const navigate = useNavigate()
  const session = useSession()
  const flow = useScreenFlow({ home: () => navigate("/", { replace: true }) }, (latest) =>
    openLinkPageFlow(
      {
        session,
        fragment,
        // Pinned to this mount: the signup wizard writing an identity must not unmount itself.
        visitor:
          enteredIdentity(
            session.identity.get(),
            session.device.get().passkeyMap,
            session.page.config.rpId,
          ) === null,
      },
      latest,
    ),
  )
  const { link, unsupported, handoff } = useStore(flow.state)
  const chainNow = usePolledChainSeconds(session)

  if (handoff) {
    return (
      <div style={{ display: "flex", justifyContent: "center", padding: 48 }}>
        <Spinner size={20} />
      </div>
    )
  }

  if (link)
    return (
      <PaylinkVisitorScreen
        link={withExpiry(link, chainNow)}
        linkPage={flow.state}
        onRetryStatus={flow.retryStatus}
      />
    )

  return (
    <OnboardingLayout>
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <ScreenNavBar title={copy.title} onLeading={() => navigate("/")} />
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            {unsupported ? copy.unsupported : copy.malformed}
          </div>
        </Card>
      </div>
    </OnboardingLayout>
  )
}
