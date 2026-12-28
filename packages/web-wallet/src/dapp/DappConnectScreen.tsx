/**
 * zk.money as a dapp's wallet. A dapp embeds this route in an iframe through the Aztec wallet-sdk
 * (`IframeWalletProvider`). The wallet-sdk handler runs the discovery, the key exchange and the
 * encrypted channel. This screen shows the connection request, the channel's emoji check, and each
 * request the dapp makes, and the user approves or rejects them here.
 */
import { hashToEmoji } from "@aztec-labs/wallet-sdk/crypto"
import {
  IframeConnectionHandler,
  type PendingSession,
} from "@aztec-labs/wallet-sdk/iframe/handlers"
import type { Contract } from "@aztec-labs/aztec.js/contracts"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { accountKitOf, getOxideToken } from "@obsidion/front-core/headless"
import { RAIL_REGISTERED, type DappTxContext, type DescribedCall } from "@obsidion/sdk"
import { useStore } from "@obsidion/front-core/react"
import { useEffect, useMemo, useRef, useState } from "react"
import copy from "@obsidion/wallet-features/dapp/dappConnect.copy"
import { DappSessions } from "@obsidion/wallet-features/flows/dapp/dappSessions"
import { DappMessageGate, guardDappMessages } from "../platform/dappMessages"
import { runDappSend } from "@obsidion/wallet-features/flows/dapp/dappSend"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { useSession } from "../session/session"
import { fmt } from "../lib/fmt"
import { createDappWallet, DappRequests, type PendingRequest } from "./dappWallet"
import {
  ANY_FUNCTION,
  ReadGrants,
  type ReadScope,
  scopesOf,
} from "@obsidion/wallet-features/flows/dapp/readGrants"

const allowedOrigins = (import.meta.env.VITE_DAPP_ORIGINS as string | undefined)
  ?.split(",")
  .map((o) => o.trim())
  .filter(Boolean)

const card: React.CSSProperties = {
  background: "#151b23",
  border: "1px solid #2a3441",
  borderRadius: 14,
  padding: 16,
  margin: "12px 0",
}
const button = (primary: boolean): React.CSSProperties => ({
  flex: 1,
  padding: "12px 14px",
  borderRadius: 10,
  border: primary ? "none" : "1px solid #3a4655",
  background: primary ? "#7ee2b8" : "transparent",
  color: primary ? "#08130e" : "#e6edf3",
  fontWeight: 700,
  fontSize: 15,
  cursor: "pointer",
})
const mono: React.CSSProperties = { fontFamily: "ui-monospace, monospace", fontSize: 12 }

function short(value: string) {
  return value.length > 18 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value
}

function CallRow({ call, caller }: { call: DescribedCall; caller?: string }) {
  return (
    <div style={{ ...mono, padding: "6px 0", borderTop: "1px solid #222c37" }}>
      <div>
        <b style={{ color: call.functionName ? "#7ee2b8" : "#ffb86b" }}>
          {call.functionName ?? `unknown function ${call.selector}`}
        </b>{" "}
        on {call.contractName ?? "unregistered contract"} {short(call.contract)}
      </div>
      {caller && <div style={{ color: "#8b98a5" }}>may be called by {short(caller)}</div>}
      {call.args.map((a, i) => (
        <div key={i} style={{ color: "#c9d4df", overflowWrap: "anywhere" }}>
          <span style={{ color: "#8b98a5" }}>{a.name}:</span> {a.value}
        </div>
      ))}
      <details style={{ color: "#8b98a5" }}>
        <summary>
          {caller ? "signed fields" : "fields"} ({call.fields.length})
        </summary>
        {call.fields.map((f, i) => (
          <div key={i} style={{ overflowWrap: "anywhere" }}>
            {i}: {f}
          </div>
        ))}
      </details>
    </div>
  )
}

function scopeLine(scope: ReadScope) {
  const contract = short(scope.contract)
  if (scope.kind === "events") return fmt(copy.scopeEvents, { contract })
  const verb = scope.kind === "simulate" ? copy.scopeSimulate : copy.scopeUtility
  const what =
    scope.fn === ANY_FUNCTION
      ? fmt(copy.scopeAnyFunction, { contract })
      : fmt(copy.scopeFunction, { fn: scope.fn, contract })
  return `${verb}: ${what}`
}

function ScopeList({ scopes }: { scopes: readonly ReadScope[] }) {
  return (
    <div style={{ ...mono, color: "#c9d4df" }} data-testid="dapp-grant-scopes">
      {scopes.map((s) => (
        <div key={JSON.stringify(s)} style={{ padding: "2px 0", overflowWrap: "anywhere" }}>
          {scopeLine(s)}
        </div>
      ))}
    </div>
  )
}

/** The live session's grants, and the button that revokes them. */
function GrantList({ grants }: { grants: ReadGrants }) {
  const scopes = useStore(grants.view)
  if (scopes.length === 0) return null
  return (
    <div style={{ marginTop: 12 }} data-testid="dapp-grants">
      <div style={{ fontSize: 13, color: "#8b98a5", marginBottom: 4 }}>{copy.grantsHeading}</div>
      <ScopeList scopes={scopes} />
      <button
        type="button"
        style={{ ...button(false), flex: "none", marginTop: 8, padding: "8px 12px" }}
        onClick={() => grants.clear()}
        data-testid="dapp-revoke-grants"
      >
        {copy.revokeGrants}
      </button>
    </div>
  )
}

function RequestCard({ pending }: { pending: PendingRequest }) {
  const { request, origin } = pending
  const [remember, setRemember] = useState(false)
  const isRead =
    request.kind === "utility" || request.kind === "simulate" || request.kind === "events"
  const grantable = isRead && scopesOf(request).length > 0
  const title = {
    grant: copy.grantTitle,
    prepare: "Prepare a transaction",
    send: "Sign a transaction",
    events: "Read your private events",
    utility: "Read your private data",
    simulate: "Simulate with your private state",
  }[request.kind]
  const calls = "calls" in request ? request.calls : []
  return (
    <div style={card} data-testid={`dapp-request-${request.kind}`}>
      <div style={{ fontSize: 13, color: "#8b98a5" }}>{origin} asks you to</div>
      <div style={{ fontSize: 18, fontWeight: 700, margin: "4px 0 10px" }}>{title}</div>
      <div style={{ maxHeight: 260, overflow: "auto" }}>
        {calls.map((c, i) => (
          <CallRow key={i} call={c} />
        ))}
        {request.kind === "send" && (
          <>
            <div
              style={{ fontSize: 13, color: "#c9d4df", margin: "10px 0 2px" }}
              data-testid="dapp-authorizations"
            >
              Your passkey signs these {request.authorizations.length} authorization
              {request.authorizations.length === 1 ? "" : "s"}, and nothing else:
            </div>
            {request.authorizations.map((a, i) => (
              <CallRow key={i} call={a} caller={a.caller} />
            ))}
          </>
        )}
        {request.kind === "grant" && <ScopeList scopes={request.scopes} />}
        {request.kind === "events" && (
          <div style={{ ...mono, color: "#c9d4df", overflowWrap: "anywhere" }}>
            <div>contract {request.contract}</div>
            <div>event {request.event}</div>
            <div>filter {request.range}</div>
          </div>
        )}
      </div>
      <div style={{ fontSize: 13, color: "#c9d4df", marginTop: 8, lineHeight: 1.5 }}>
        {request.kind === "prepare" &&
          "Approving lets zk.money simulate these calls with your private state, to find what they need you to sign. Nothing is signed yet."}
        {request.kind === "send" && (
          <>
            <div>
              {request.token
                ? `It moves an ox token (${short(
                    request.token,
                  )}). The Oxide co-signer signs its notes.`
                : "It moves no ox token."}
            </div>
            <div>Fee: sponsored by zk.money. One passkey prompt.</div>
          </>
        )}
        {isRead && `Approving asks for your passkey. The result goes to ${origin}.`}
        {request.kind === "grant" && fmt(copy.grantBody, { origin })}
      </div>
      {grantable && (
        <label
          style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13, marginTop: 10 }}
        >
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            data-testid="dapp-remember"
          />
          <span>{copy.remember}</span>
        </label>
      )}
      <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
        <button
          type="button"
          style={button(false)}
          onClick={pending.reject}
          data-testid="dapp-reject"
        >
          Reject
        </button>
        <button
          type="button"
          style={button(true)}
          onClick={() => pending.approve(grantable && remember)}
          data-testid="dapp-approve"
        >
          {request.kind === "prepare" ? "Continue" : "Approve"}
        </button>
      </div>
    </div>
  )
}

export function DappConnectScreen() {
  const session = useSession()
  const requests = useMemo(() => new DappRequests(), [])
  const [discovery, setDiscovery] = useState<PendingSession>()
  const [connected, setConnected] = useState<{ sessionId: string; origin: string; emoji: string }>()
  const [pending, setPending] = useState<PendingRequest[]>([])
  const [log, setLog] = useState<string[]>([])
  // The live session's grants, which end with it.
  const [grants, setGrants] = useState<ReadGrants>()
  const [account, setAccount] = useState<string>()
  const handlerRef = useRef<IframeConnectionHandler>(undefined)
  const gate = useMemo(() => new DappMessageGate(), [])

  useEffect(() => requests.subscribe(setPending), [requests])

  useEffect(() => {
    let stopped = false
    let endAll = () => {}
    // Before the handler's own listener: messages from another window or origin never reach it.
    const unguard = guardDappMessages(window, gate)
    const addLog = (line: string) =>
      setLog((l) => [...l.slice(-30), `${new Date().toLocaleTimeString()} ${line}`])

    void (async () => {
      const kit = await accountKitOf(session)
      if (stopped) return
      setAccount(kit.account.getAddress().toString())
      const tokens = async (): Promise<Contract[]> => {
        const addresses = new Set<string>([kit.tokenService.tokenAddress.toString()])
        try {
          const { holdings } = await session.page.chain.holdings.read()
          for (const h of holdings)
            addresses.add(AztecAddress.fromStringUnsafe(h.l2Token).toString())
        } catch (err) {
          addLog(`holdings unread: ${String(err)}`)
        }
        return Promise.all(
          [...addresses].map((a) => getOxideToken(kit.wallet, kit.contractService, a)),
        ) as unknown as Promise<Contract[]>
      }
      const txContext = async (): Promise<DappTxContext> => ({
        wallet: kit.wallet,
        contractService: kit.contractService,
        account: kit.account,
        sponsor: await session.page.sponsors.context({ ...kit, session }, RAIL_REGISTERED),
        tokens: await tokens(),
        teeSignerOf: (token) => session.page.chain.teeSignerOfToken(token.address.toString()),
      })
      // One live session: the handler asks for its adapter on every message.
      const sessions = new DappSessions<{
        wallet: ReturnType<typeof createDappWallet>
        ended: AbortController
      }>()
      // Rejects open requests and stops work the adapter already started (a plan, a passkey prompt).
      endAll = () => {
        requests.rejectAll()
        const live = sessions.current()
        if (live) sessions.end(live.sessionId)
      }
      const handler = new IframeConnectionHandler(
        {
          walletId: "zk-money",
          walletName: "zk.money",
          walletVersion: "dapp-connect-prototype",
          allowedOrigins,
          logger: console,
        },
        {
          onPendingDiscovery: (s) => {
            setDiscovery(s)
          },
          onSessionEstablished: (s) => {
            // The adapter lives exactly as long as the established session.
            const ended = new AbortController()
            // Grants belong to this session alone, and end with it.
            const sessionGrants = new ReadGrants()
            const replaced = sessions.start(s, {
              ended,
              wallet: createDappWallet(s.origin, s.appId, {
                wallet: kit.wallet,
                account: kit.account,
                txContext,
                runSend: (call, send) =>
                  runDappSend(
                    session,
                    flowCancelled(session.page.platform),
                    kit.wallet.node,
                    { ...call, networkId: kit.wallet.networkId.toLowerCase() },
                    send,
                  ),
                requests,
                grants: sessionGrants,
                log: addLog,
                signal: ended.signal,
              }),
            })
            if (replaced) {
              // The session before it ends: its open requests fail, and its dapp hears it.
              requests.rejectAll()
              handler.terminateSession(replaced.sessionId)
            }
            setGrants(sessionGrants)
            setConnected({
              sessionId: s.sessionId,
              origin: s.origin,
              emoji: hashToEmoji(s.verificationHash),
            })
            addLog(`connected to ${s.origin}`)
          },
          onSessionTerminated: (sessionId) => {
            gate.forget(sessionId)
            if (!sessions.end(sessionId)) return
            requests.rejectAll()
            setDiscovery(undefined)
            setConnected(undefined)
            setGrants(undefined)
            addLog("disconnected")
          },
          // Only the live session's app gets a wallet, so a late message cannot open an approval,
          // and a message naming another app cannot reach its adapter.
          getWallet: (appId) => {
            const adapter = sessions.adapterFor(appId)
            if (!adapter) return Promise.reject(new Error("no live zk.money connection"))
            return Promise.resolve(adapter.wallet)
          },
        },
      )
      handlerRef.current = handler
      handler.start()
      addLog("ready for a dapp")
    })().catch((err: unknown) => addLog(`failed to start: ${String(err)}`))

    return () => {
      stopped = true
      endAll()
      handlerRef.current?.stop?.()
      unguard()
    }
  }, [session, requests, gate])

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "#0d1117",
        color: "#e6edf3",
        padding: 16,
        fontFamily: "Inter, system-ui, sans-serif",
      }}
      data-testid="dapp-connect"
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div style={{ fontSize: 20, fontWeight: 800 }}>zk.money</div>
        <div style={{ fontSize: 12, color: "#8b98a5" }}>dapp connection</div>
      </div>
      {account && (
        <div style={{ ...mono, color: "#8b98a5", marginTop: 4 }}>account {short(account)}</div>
      )}

      {discovery && !connected && (
        <div style={card} data-testid="dapp-discovery">
          <div style={{ fontSize: 13, color: "#8b98a5" }}>A site wants to connect</div>
          <div style={{ fontSize: 18, fontWeight: 700, margin: "4px 0" }}>{discovery.origin}</div>
          <div style={{ fontSize: 13, color: "#c9d4df" }}>
            It will see your account address. It must ask you before each transaction and each
            private read.
          </div>
          <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
            <button
              type="button"
              style={button(false)}
              onClick={() => {
                handlerRef.current?.rejectDiscovery(discovery.requestId)
                gate.forget(discovery.requestId)
                setDiscovery(undefined)
              }}
            >
              Reject
            </button>
            <button
              type="button"
              style={button(true)}
              data-testid="dapp-connect-approve"
              onClick={() => handlerRef.current?.approveDiscovery(discovery.requestId)}
            >
              Connect
            </button>
          </div>
        </div>
      )}

      {connected && (
        <div style={card} data-testid="dapp-connected">
          <div style={{ fontSize: 13, color: "#8b98a5" }}>Connected to {connected.origin}</div>
          <div style={{ fontSize: 13, color: "#c9d4df", margin: "6px 0" }}>
            Check that the site shows the same emoji:
          </div>
          <div style={{ fontSize: 26, letterSpacing: 4 }} data-testid="dapp-emoji">
            {connected.emoji}
          </div>
          <button
            type="button"
            style={{ ...button(false), flex: "none", marginTop: 8, padding: "8px 12px" }}
            onClick={() => handlerRef.current?.terminateSession(connected.sessionId)}
            data-testid="dapp-disconnect"
          >
            {copy.disconnect}
          </button>
          {grants && <GrantList grants={grants} />}
        </div>
      )}

      {pending.map((p) => (
        <RequestCard key={p.id} pending={p} />
      ))}

      <div style={{ ...card, ...mono, color: "#8b98a5", maxHeight: 180, overflow: "auto" }}>
        {log.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
      </div>
    </div>
  )
}
