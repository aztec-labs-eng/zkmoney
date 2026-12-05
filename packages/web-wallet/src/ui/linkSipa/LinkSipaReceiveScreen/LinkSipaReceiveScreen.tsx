import { useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { decodeLinkSipaLink } from "@obsidion/sdk"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { receiveLinkSipa } from "@obsidion/wallet-features/flows/linkSipa/receiveLinkSipa"
import copy from "@obsidion/wallet-features/linkSipa/LinkSipaScreen/LinkSipaScreen.copy"
import { useSession } from "../../../session/session"
import { useAsyncAction } from "../../parts/hooks"
import { LinkSipaCard, LinkSipaFrame, LinkSipaMalformed } from "../LinkSipaCard/LinkSipaCard"

/**
 * `/gift/receive#fragment`: an account receives a link SIPA. One tap sends the sponsored
 * transaction that has the link pay one of the account's deposit addresses, and the money arrives
 * as a deposit does. The wallet's gates sit above it, so the account is unlocked and its sponsored
 * rail is ready.
 */
export function LinkSipaReceiveScreen() {
  const fragment = useLocation().hash.replace(/^#/, "")
  if (!decodeLinkSipaLink(fragment)) return <LinkSipaMalformed />
  return <LinkSipaReceive key={fragment} fragment={fragment} />
}

function LinkSipaReceive({ fragment }: { fragment: string }) {
  const navigate = useNavigate()
  const session = useSession()
  const { busy, run } = useAsyncAction()
  // Kept here: once the claim runs, the link reads as claimed, which is this account's doing.
  const [started, setStarted] = useState(false)
  const receive = () =>
    run(
      async () => {
        await receiveLinkSipa(session, fragment)
        setStarted(true)
      },
      // No analytics action: only the error report is labeled.
      undefined,
      "link-sipa:receive",
    )
  const sent = (
    <>
      <p className="ww-paylink-summary__caption" data-testid="link-sipa-started">
        {copy.account.started}
      </p>
      <PrimaryGradientButton
        title={copy.account.goHome}
        buttonStyle="dark"
        onClick={() => navigate("/")}
      />
    </>
  )
  if (started) return <LinkSipaFrame>{sent}</LinkSipaFrame>
  return (
    <LinkSipaCard fragment={fragment}>
      {() => (
        <>
          <p className="ww-paylink-summary__caption">{copy.account.caption}</p>
          <PrimaryGradientButton
            title={copy.account.receive}
            testId="link-sipa-receive"
            isLoading={busy}
            onClick={receive}
          />
        </>
      )}
    </LinkSipaCard>
  )
}
