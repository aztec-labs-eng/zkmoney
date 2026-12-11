import type { KycStep } from "@obsidion/front-core"
import { loadCardVaultArtifact } from "@obsidion/sdk"
import copy from "@obsidion/wallet-features/card/card.copy"
import { parseCardConfig, type CardConfig } from "@obsidion/wallet-features/card/cardConfig"
import { loadCardOverview, type CardOverview, type CardPort } from "@obsidion/wallet-features/card/cardPort"
import { openCardClient, type CardSession } from "@obsidion/wallet-features/flows/card/openCardClient"
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import { useSession } from "../../session/session"

/** The identity step. A build with the zkPassport verifier replaces it; this one shows the stub and sends no proof. */
export const stubKyc: KycStep = {
  collect: async () => ({ encryptedKyc: "", kycProof: "" }),
}

/** The compiled Vault, if this build carries it. `import.meta.glob` finds nothing when the file is absent. */
const vaultArtifacts = import.meta.glob("./artifacts/vault-Vault.json", { import: "default" })

/** The card config of this build (`VITE_CARD_CONFIG`, JSON). Undefined when the build has none. */
export function buildCardConfig(): CardConfig | undefined {
  const json = import.meta.env.VITE_CARD_CONFIG as string | undefined
  return json ? parseCardConfig(json) : undefined
}

export type OverviewState =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; overview: CardOverview }

interface CardContextValue {
  port: CardPort
  overview: OverviewState
  /** Reads the card state again: after a send, or a retry. */
  reload(): void
  /** Milliseconds since the epoch. The page's clock, or a test's. */
  now(): number
}

const CardContext = createContext<CardContextValue | null>(null)

export function useCard(): CardContextValue {
  const value = useContext(CardContext)
  if (!value) throw new Error("the card screens need a CardProvider")
  return value
}

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** Holds the overview of one card port for the card screens. A screen test passes a fake port. */
export function CardProvider({
  port,
  children,
  now = Date.now,
}: {
  port: CardPort
  children: ReactNode
  now?: () => number
}) {
  const [overview, setOverview] = useState<OverviewState>({ status: "loading" })
  const [round, setRound] = useState(0)

  useEffect(() => {
    let live = true
    loadCardOverview(port).then(
      (loaded) => live && setOverview({ status: "ready", overview: loaded }),
      (error: unknown) => live && setOverview({ status: "failed", message: messageOf(error) }),
    )
    return () => {
      live = false
    }
  }, [port, round])

  const reload = useCallback(() => setRound((n) => n + 1), [])
  const value = useMemo(() => ({ port, overview, reload, now }), [port, overview, reload, now])
  return <CardContext.Provider value={value}>{children}</CardContext.Provider>
}

/** Builds the port over the open session: the config, the compiled Vault, then the client. */
async function openPort(session: CardSession, kyc: KycStep): Promise<CardPort> {
  const config = buildCardConfig()
  if (!config) throw new Error(copy.notConfigured)
  const load = Object.values(vaultArtifacts)[0]
  if (!load) throw new Error(copy.noArtifact)
  return openCardClient(session, config, loadCardVaultArtifact(await load()), kyc)
}

/**
 * Opens the real card client over the session when the tab mounts, so none of the card code runs before the user
 * opens the tab (NFR 39). It shows the client's own error when the build lacks the config or the Vault.
 */
export function SessionCardProvider({
  children,
  kyc = stubKyc,
  fallback,
}: {
  children: ReactNode
  kyc?: KycStep
  fallback(state: { status: "loading" } | { status: "failed"; message: string }): ReactNode
}) {
  const session = useSession()
  const [state, setState] = useState<
    { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; port: CardPort }
  >({ status: "loading" })

  useEffect(() => {
    let live = true
    openPort(session as unknown as CardSession, kyc).then(
      (port) => live && setState({ status: "ready", port }),
      (error: unknown) => live && setState({ status: "failed", message: messageOf(error) }),
    )
    return () => {
      live = false
    }
  }, [session, kyc])

  if (state.status !== "ready") return <>{fallback(state)}</>
  return (
    <CardProvider port={state.port} now={session.page.now}>
      {children}
    </CardProvider>
  )
}
