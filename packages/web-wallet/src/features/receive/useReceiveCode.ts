import {
  RequestStorage,
  SIPADepositStore,
  TransactionStorage,
  isUnfundedSipaDeposit,
  payerAddedToContacts,
  randomCodeRequestId,
  payerForPaidLink,
  useAssetContext,
  useAztecContext,
  useContactsDirectory,
  useContractServiceContext,
} from "@obsidion/front-core"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { formatUnits } from "viem"
import { getConfig } from "../../config/env"
import { isDemoMode } from "../../dev/demoFlag"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { pauseWhenHidden } from "../../platform/visibilityScheduler"
import { readL1TokenBalance } from "../deposit/l1DepositTokenBalance"
import { sipaFundingTokens } from "../deposit/loadDepositFacts"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { createAndStoreRequestLink, requestLinkOrigin } from "../requests/requestLinkCreation"
import {
  CODE_ADDRESS_MAX_AGE_MS,
  codeIsStale,
  currentCode,
  generateRequestCode,
  nextCode,
  openCode,
  receiveCodeKey,
  type CodeDeps,
  type CodeForm,
  type ReceiveCode,
} from "./receiveCode"

/** As often as the deposit screen reads a watched address. */
const POLL_MS = 10_000

export interface CodePayment {
  amount: number
  via: "private" | "ethereum"
  /** Who paid; an Ethereum payment names nobody. */
  payer?: string
  /** The payer is now a full contact. */
  added?: boolean
  /** The paid code held an address, so the next one holds a new one. */
  hadAddress: boolean
}

/** What a claimed deposit to the code's address credited; the request's own amount without one. */
async function sweptAmount(code: ReceiveCode, requested: number): Promise<number> {
  if (!code.address) return requested
  const store = SIPADepositStore.get(webStorage)
  await store.load()
  const credited = Number(store.get(code.address)?.amount)
  return credited > 0 ? credited : requested
}

/**
 * Receive's code and what paid it. Watches the address on Ethereum and the request id on private
 * transfers; a payment moves the code to the next ready address.
 */
export function useReceiveCode(enabled: boolean, { manual = false }: { manual?: boolean } = {}) {
  const identity = loadWalletIdentity()
  const tag = identity?.handle
  const { rollupAddress, obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const { tokenService } = useAssetContext()
  const [code, setCode] = useState<ReceiveCode>()
  const [payment, setPayment] = useState<CodePayment>()
  const [failed, setFailed] = useState(false)
  const contacts = useContactsDirectory()
  const directory = useRef(contacts)
  directory.current = contacts

  const walletDeps = useMemo((): CodeDeps | null => {
    if (!enabled || !tag || !rollupAddress || !obsidionWallet || !contractService || !tokenService)
      return null
    return {
      key: receiveCodeKey(rollupAddress, tag) + (manual ? ".request" : ""),
      readyAddress: () =>
        getSipaDepositGateway()
          .readyAddress(obsidionWallet, contractService, tag, CODE_ADDRESS_MAX_AGE_MS)
          .catch((err) => {
            console.warn("[receive] no ready address:", err)
            return null
          }),
      mint: async (args) => {
        const token = await tokenService.fetchTokenInformation()
        return createAndStoreRequestLink(
          {
            requestId: randomCodeRequestId(),
            compact: true,
            requesterTag: tag,
            requesterAddress: identity?.address,
            tokenAddress: token.address,
            tokenDecimals: token.decimals,
            tokenSymbol: token.symbol,
            networkId: rollupAddress,
            baseUrl: requestLinkOrigin(),
            ...args,
          },
          RequestStorage.get(),
        )
      },
      cancel: (requestId) => RequestStorage.get().applyStatus(requestId, "cancelled"),
      paid: async (code) => {
        const row = await RequestStorage.get().findById(code.requestId)
        if (row?.status === "fulfilled") return true
        if (!code.address) return false
        const store = SIPADepositStore.get(webStorage)
        await store.load()
        const record = store.get(code.address)
        return !!record && !isUnfundedSipaDeposit(record)
      },
    }
  }, [
    enabled,
    tag,
    rollupAddress,
    obsidionWallet,
    contractService,
    tokenService,
    identity?.address,
    manual,
  ])
  // Dev demo has no wallet; a production build drops this body and the import with it.
  const [demoDeps, setDemoDeps] = useState<CodeDeps>()
  useEffect(() => {
    if (!import.meta.env.DEV || !isDemoMode() || !enabled || !tag) return
    void import("../../dev/demoReceiveCode").then(({ demoCodeDeps, demoPayment }) => {
      const deps = demoCodeDeps(tag)
      setDemoDeps({ ...deps, key: deps.key + (manual ? ".request" : "") })
      setPayment(demoPayment(location.search))
    })
  }, [enabled, tag, manual])
  const deps = enabled ? demoDeps ?? walletDeps : null
  const session = useRef<{
    deps: CodeDeps | null
    revision: number
    loading: boolean
    paidRequest?: string
    retry?: ReturnType<typeof setTimeout>
  }>(undefined)
  useEffect(() => {
    const current: NonNullable<typeof session.current> = { deps, revision: 0, loading: false }
    session.current = current
    return () => {
      session.current = undefined
      clearTimeout(current.retry)
    }
  }, [deps])

  // One write at a time: two mints would show one code and leave the other's request behind.
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const run = useCallback(<T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(task, task)
    queue.current = next.catch(() => {})
    return next
  }, [])

  const load = useCallback(
    (read: (deps: CodeDeps) => Promise<ReceiveCode>) => {
      const current = session.current
      if (!deps || current?.deps !== deps || current.loading) return
      current.loading = true
      const revision = current.revision
      const live = () => session.current === current && current.revision === revision
      void run(async () => (live() ? read(deps) : undefined))
        .then((c) => {
          if (!live() || !c) return
          setFailed(false)
          setCode(c)
        })
        .catch((err) => {
          if (!live()) return
          console.warn("[receive] code not minted:", err)
          setFailed(true)
        })
        .finally(() => {
          current.loading = false
        })
    },
    [deps, run],
  )
  const refresh = useCallback(() => load(currentCode), [load])

  // The menu opens on an any-amount code, retried while it cannot be made.
  useEffect(() => {
    if (!manual) load(openCode)
  }, [load, manual])
  useEffect(() => {
    if (manual || !failed || code) return
    const timer = setTimeout(() => load(openCode), POLL_MS)
    return () => clearTimeout(timer)
  }, [failed, code, load, manual])

  // A paid code never shows again: it is dropped at once and its replacement retried until minted.
  const paid = useCallback(
    (paidCode: ReceiveCode, found: Omit<CodePayment, "hadAddress">) => {
      const current = session.current
      if (!deps || current?.deps !== deps || current.paidRequest === paidCode.requestId) return
      current.paidRequest = paidCode.requestId
      const revision = ++current.revision
      const live = () => session.current === current && current.revision === revision
      setPayment({ ...found, hadAddress: !!paidCode.address })
      setCode(undefined)
      if (paidCode.address) void getSipaDepositGateway().wakeDeposit(paidCode.address)
      const replace = () =>
        void run(async () => (live() ? nextCode(deps, paidCode) : undefined))
          .then((next) => {
            if (live() && next) setCode(next)
          })
          .catch((err) => {
            if (!live()) return
            console.warn("[receive] next code not minted, retrying:", err)
            current.retry = setTimeout(replace, POLL_MS)
          })
      replace()
    },
    [deps, run],
  )

  // Ethereum: the address's balance. A code waiting for an address takes one when ready, and a
  // stale one is replaced.
  useEffect(() => {
    if (!deps || !code || payment) return
    if (import.meta.env.DEV && isDemoMode()) return
    let cancelled = false
    let reading = false
    const tick = async () => {
      if (cancelled || reading) return
      if (!code.address) return refresh()
      reading = true
      try {
        const meta = await getSipaDepositGateway().tokenMeta()
        for (const token of sipaFundingTokens(getConfig().network, meta)) {
          if (cancelled) return
          const balance = await readL1TokenBalance(token.address, code.address)
          if (cancelled) return
          if (balance > 0n) {
            return paid(code, {
              via: "ethereum",
              amount: Number(formatUnits(balance, token.decimals)),
            })
          }
        }
        if (codeIsStale(code, Date.now())) refresh()
      } finally {
        reading = false
      }
    }
    const timer = pauseWhenHidden.setInterval(() => {
      tick().catch((err) => console.warn("[receive] address read failed:", err))
    }, POLL_MS)
    return () => {
      cancelled = true
      pauseWhenHidden.clearInterval(timer)
    }
  }, [deps, code, payment, paid, refresh])

  // Private: the fulfillment reconciler marks the code's request paid.
  useEffect(() => {
    if (!deps || !code || payment) return
    const store = RequestStorage.get()
    let active = true
    let checking = false
    let again = false
    const check = async () => {
      if (!active) return
      if (checking) {
        again = true
        return
      }
      checking = true
      try {
        const row = await store.findById(code.requestId)
        if (!active || row?.status !== "fulfilled") return
        const hash = row.fulfillmentTxHash?.toLowerCase()
        const receives = await TransactionStorage.get(webStorage).findReceivesByRequestId(
          code.requestId,
        )
        if (!active) return
        const tx = receives.find((r) => r.txHash?.toLowerCase() === hash)
        if (!tx) {
          const amount = await sweptAmount(code, row.amount)
          if (active) paid(code, { via: "ethereum", amount })
          return
        }
        const payer = payerForPaidLink(row, receives, directory.current)
        paid(code, {
          via: "private",
          amount: tx.token.amount * (tx.token.price || 1),
          payer: payer?.displayName,
          added: payerAddedToContacts(payer),
        })
      } finally {
        checking = false
        if (active && again) {
          again = false
          onChange()
        }
      }
    }
    const onChange = () =>
      void check().catch((err) => console.warn("[receive] payment read failed:", err))
    onChange()
    const unsubscribe = store.subscribe(onChange)
    return () => {
      active = false
      unsubscribe()
    }
  }, [deps, code, payment, paid])

  const generate = useCallback(
    async (form: CodeForm) => {
      const current = session.current
      if (!deps || current?.deps !== deps) throw new Error("wallet not ready")
      const revision = ++current.revision
      clearTimeout(current.retry)
      const generated = await run(() => generateRequestCode(deps, form))
      if (session.current === current && current.revision === revision) {
        setCode(generated)
        setPayment(undefined)
        setFailed(false)
      }
      return generated
    },
    [deps, run],
  )

  return {
    tag,
    code,
    payment,
    failed,
    ready: !!deps,
    generate,
    showCode: () => setPayment(undefined),
  }
}
