import { codeCopy } from "@obsidion/wallet-features/errorCatalog"
import { cardUI } from "@obsidion/wallet-features/card/card.copy"
import { UNREAD } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { openCardAccessFlow } from "@obsidion/wallet-features/flows/card/cardAccessFlow"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { useSession } from "../../../session/session"
import { CardWorkspace } from "../CardWorkspace/CardWorkspace"
import { PageHeader, PrimaryGradientButton } from "@obsidion/web-ds"
import { cardCopy } from "@obsidion/wallet-features/card/card.copy"
import { hexToBytes } from "viem"
import styles from "./CardScreen.module.css"

/** Card code loads only on this route. Profile omission cannot activate an example program. */
export function CardScreen() {
  const session = useSession()
  const program = session.page.config.card
  const flow = useScreenFlow(undefined, () =>
    openCardAccessFlow(
      session,
      program && {
        url: program.gatewayUrl,
        audience: program.audience,
        chain: program.chain,
        program: program.programId,
        signingPublicKey: hexToBytes(program.gatewaySigningKey as `0x${string}`),
      },
      fetch,
      { requestRef: () => crypto.randomUUID(), auth: session.auth, query: session.page.query },
    ),
  )
  const state = useStore(flow.state)
  const connection = useStore(flow.connection)
  const failure = useStore(flow.failure)
  const snapshot = useStore(flow.snapshot ?? UNREAD)
  const history = useStore(flow.history ?? UNREAD)
  const applications = useStore(flow.applications ?? UNREAD)
  const disputes = useStore(flow.disputes ?? UNREAD)
  const loaded = snapshot.status === "ready" ? snapshot.value : undefined
  const ready = connection === "ready"
  const checkpointFresh =
    loaded?.vaults.every((vault) => vault.observation.state === "current") ?? false
  return (
    <main className={styles.page} data-testid="card-screen">
      {!ready && <PageHeader title={cardCopy.title} />}
      {(!ready || failure || snapshot.error !== undefined || snapshot.status === "pending") && (
        <section className={styles.status} aria-labelledby={!ready ? "card-status" : undefined}>
          {!ready && (
            <div className={styles.card} aria-hidden="true">
              <span>{cardUI.zkMoney}</span>
              <strong>{cardUI.card}</strong>
            </div>
          )}
          {!ready && (
            <h2 id="card-status">
              {!program
                ? cardCopy.unavailable
                : connection === "connecting"
                ? cardUI.connectingYourCardAccount
                : cardUI.connectYourCardAccount}
            </h2>
          )}
          {!program ? (
            <p>{cardCopy.unavailableDetail}</p>
          ) : (
            !ready && <p>{cardUI.useACurrentAccountPasskeyTo}</p>
          )}
          {program && (!ready || snapshot.error !== undefined) && (
            <PrimaryGradientButton
              title={connection === "failed" ? cardCopy.retry : cardUI.connectWithPasskey}
              isLoading={connection === "connecting"}
              onClick={() => void flow.connect()}
            />
          )}
          {failure && (
            <p role="alert" data-error-code={failure.code}>
              {codeCopy(failure)}
            </p>
          )}
          {program && !ready && <p>{cardCopy.reconnect}</p>}
          {ready && snapshot.status === "pending" && (
            <p role="status">{cardUI.loadingCardBalancesAndActivity}</p>
          )}
          {snapshot.error !== undefined && (
            <p role="alert">{cardUI.cardValuesAreUnavailableRefreshBefore}</p>
          )}
        </section>
      )}
      {program && ready && (
        <CardWorkspace
          state={state}
          snapshot={loaded}
          applications={applications}
          disputes={disputes}
          connected={ready}
          refreshRecords={flow.refreshRecords}
          history={history.status === "ready" ? history.value : undefined}
          fresh={
            ready && checkpointFresh && snapshot.status === "ready" && snapshot.error === undefined
          }
          decimals={program?.asset.decimals ?? 0}
          symbol={program?.asset.symbol ?? ""}
          enabled={ready && snapshot.status === "ready" && snapshot.error === undefined}
          open={flow.open}
          submit={(action, fields) => {
            if ((action === "lock" || action === "caps") && program)
              void flow.control(action, fields, program.asset.decimals)
          }}
          check={() => void flow.check()}
        />
      )}
      {program && ready && <p className={styles.footnote}>{cardCopy.reconnect}</p>}
    </main>
  )
}
