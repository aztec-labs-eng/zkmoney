import { useCallback, useEffect, useState } from "react"
import {
  BenchContext,
  createAccount,
  initBench,
  rehydrateAccount,
  runTransfer,
  wipe,
} from "./bench"
import { loadStoredAccount } from "./alphaAuth"
import { TRANSFER_RECIPIENT } from "./constants"
import { DEFAULT_PROFILE_URL, resolveBenchConfig } from "./bootConfig"

type Status = "boot" | "no-account" | "ready" | "working" | "error"

export default function App() {
  const [status, setStatus] = useState<Status>("boot")
  const [bootMsg, setBootMsg] = useState("checking sandbox...")
  const [addr, setAddr] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ctx, setCtx] = useState<BenchContext | null>(null)
  const [nodeUrl, setNodeUrl] = useState<string>("")
  const profileUrl = import.meta.env?.VITE_CONFIG_PROFILE_URL ?? DEFAULT_PROFILE_URL

  // Boot: check sandbox, init wallet, rehydrate account if we have one.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        setBootMsg("resolving sandbox profile...")
        // Probe the node the PROFILE names — probing a hardcoded one would report a healthy
        // sandbox while the bench talked to a different node.
        const boot = await resolveBenchConfig()
        setNodeUrl(boot.nodeUrl)

        setBootMsg("checking sandbox is reachable...")
        const res = await fetch(boot.nodeUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", method: "node_getNodeInfo", params: [], id: 1 }),
        })
        if (!res.ok) throw new Error(`sandbox not reachable at ${boot.nodeUrl}`)

        setBootMsg("booting PXE (WASM prover)...")
        const bench = await initBench(boot)
        if (cancelled) return

        const stored = loadStoredAccount()
        if (stored) {
          setBootMsg("rehydrating account...")
          const account = await rehydrateAccount(bench, stored)
          setAddr(account.getAddress().toString())
          setCtx(bench)
          setStatus("ready")
        } else {
          setCtx(bench)
          setStatus("no-account")
        }
      } catch (e: unknown) {
        console.error(e)
        if (cancelled) return
        setErr(e instanceof Error ? e.message : String(e))
        setStatus("error")
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const withGuard = useCallback(
    (fn: () => Promise<unknown>) => async () => {
      if (!ctx) return
      setStatus("working")
      setErr(null)
      try {
        await fn()
        setStatus("ready")
      } catch (e: unknown) {
        console.error(e)
        setErr(e instanceof Error ? e.message : String(e))
        setStatus("ready")
      }
    },
    [ctx],
  )

  const onCreate = useCallback(async () => {
    if (!ctx) return
    setStatus("working")
    setErr(null)
    try {
      const account = await createAccount(ctx)
      setAddr(account.getAddress().toString())
      setStatus("ready")
    } catch (e: unknown) {
      console.error(e)
      setErr(e instanceof Error ? e.message : String(e))
      setStatus("no-account")
    }
  }, [ctx])

  const onWipe = useCallback(async () => {
    if (!confirm("Wipe all local state (passkey metadata + PXE store)? The page will reload.")) {
      return
    }
    await wipe()
    window.location.reload()
  }, [])

  const busy = status === "working" || status === "boot"

  return (
    <div className="mx-auto max-w-2xl p-8 space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">zk.money Wallet Bench</h1>
        <p className="text-sm text-neutral-400 mt-1">
          Benchmarks WASM proving of an Aztec transaction through ObsidionAccount + Obsidion token,
          paid via custom sponsorFPC. Per-kernel timings are printed to the DevTools console by the
          PXE fork.
        </p>
      </header>

      <section className="rounded-lg border border-neutral-800 p-4 space-y-1 text-sm">
        <div>
          <span className="text-neutral-500">status:</span>{" "}
          <span className="font-mono">{status}</span>
          {status === "boot" && <span className="ml-2 text-neutral-400">({bootMsg})</span>}
        </div>
        <div className="text-neutral-500">
          node: <span className="font-mono text-neutral-300">{nodeUrl}</span>
        </div>
        <div className="text-neutral-500">
          profile: <span className="font-mono text-neutral-300">{profileUrl}</span>
        </div>
        <div className="text-neutral-500">
          recipient:{" "}
          <span className="font-mono text-neutral-300">
            {TRANSFER_RECIPIENT.slice(0, 14)}…{TRANSFER_RECIPIENT.slice(-6)}
          </span>
        </div>
        <div className="text-neutral-500">
          account:{" "}
          <span className="font-mono text-neutral-300">
            {addr ? `${addr.slice(0, 14)}…${addr.slice(-6)}` : "(none)"}
          </span>
        </div>
      </section>

      {err && (
        <div className="rounded-lg border border-red-900/60 bg-red-950/40 p-3 text-sm text-red-300 whitespace-pre-wrap">
          {err}
        </div>
      )}

      <section className="grid grid-cols-2 gap-3">
        <Btn
          onClick={onCreate}
          disabled={busy || status !== "no-account"}
          label="Create Account"
          hint="Generates a master secret + passkey. No tx yet."
        />
        <Btn
          onClick={withGuard(() => runTransfer(ctx!))}
          disabled={busy || status !== "ready"}
          label="Transfer 1 USDC (BENCHMARK)"
          hint="Private→private. Account must be pre-funded via L1-deposit."
        />
        <Btn
          onClick={onWipe}
          disabled={busy}
          label="Wipe & Restart"
          hint="Clears passkey metadata + PXE IndexedDB. Reloads the page."
          danger
        />
      </section>

      <footer className="text-xs text-neutral-500">
        Open DevTools → Console to see the proving breakdown (pxe:bb:wasm:bundle logs).
      </footer>
    </div>
  )
}

function Btn(props: {
  onClick: () => void
  disabled: boolean
  label: string
  hint: string
  danger?: boolean
}) {
  return (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      className={
        "rounded-lg border px-4 py-3 text-left transition " +
        (props.danger
          ? "border-red-900 hover:bg-red-950/40 "
          : "border-neutral-800 hover:bg-neutral-900 ") +
        "disabled:opacity-40 disabled:cursor-not-allowed"
      }
    >
      <div className="font-medium">{props.label}</div>
      <div className="text-xs text-neutral-500 mt-0.5">{props.hint}</div>
    </button>
  )
}
