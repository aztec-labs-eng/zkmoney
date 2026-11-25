import {
  isUnfundedSipaDeposit,
  payerAddedToContacts,
  type ReceiveCode,
  NO_SERVICE,
  serviceStatus,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useContactDirectory } from "../../session/contacts"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { isDemoMode } from "../../dev/demoFlag"
import { useSession } from "../../session/session"
import { useDepositWatch } from "@obsidion/wallet-features/flows/sipa/useDepositWatch"
import {
  clearCode,
  codeIsStale,
  currentCode,
  nextCode,
  openCode,
  setCodeAmount,
  type CodeDeps,
  type CodeForm,
} from "@obsidion/wallet-features/receive/receiveCode"
import {
  watchRequestPayment,
  type CodePayment,
  type PaidCode,
} from "@obsidion/wallet-features/flows/receive/watchRequestPayment"
import { walletCodeDeps } from "@obsidion/wallet-features/flows/receive/walletCodeDeps"

/** How often a failed or address-less code is retried. */
const POLL_MS = 10_000

/**
 * Receive's code and what paid it. Watches the address on Ethereum and the request id on private
 * transfers; a payment moves the code to the next ready address.
 */
export function useReceiveCode(enabled: boolean) {
  const identity = useStore(useSession().identity).value
  const tag = identity?.handle
  const session = useSession()
  const { now } = session.page
  const rollupAddress = useStore(session.page.networkId)
  const { requests, sipaDeposits, sipaAddresses, receiveCodes, token } = session
  const contracts = useStore(session.contractService, serviceStatus)
  const tokenStatus = useStore(token ?? NO_SERVICE, serviceStatus)
  const built = contracts === "ready" && tokenStatus === "ready"
  /** The code this visit resolved, as committed; a saved code shows only once it is resolved. */
  const [code, setCode] = useState<ReceiveCode>()
  const [paidWith, setPayment] = useState<PaidCode>()
  const [failed, setFailed] = useState(false)
  const contacts = useContactDirectory()
  const directory = useRef(contacts)
  directory.current = contacts

  // Approval can land after the receipt shows, so `added` follows the contacts.
  const payerContact = contacts.contacts.find((c) => c.id === paidWith?.payerId)
  const payment = useMemo((): CodePayment | undefined => {
    if (!paidWith) return undefined
    const { payerId: _, ...shown } = paidWith
    return { ...shown, added: payerAddedToContacts(payerContact) }
  }, [paidWith, payerContact])

  const walletDeps = useMemo((): CodeDeps | null => {
    if (!enabled || !tag || !rollupAddress || !built) return null
    return walletCodeDeps(session, { tag, networkId: rollupAddress, requester: identity?.address })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ZKM-1941
  }, [
    enabled,
    tag,
    rollupAddress,
    built,
    token,
    identity?.address,
    requests,
    sipaDeposits,
    sipaAddresses,
    receiveCodes,
  ])
  // Dev demo has no wallet; a production build drops this body and the import with it.
  const [demoDeps, setDemoDeps] = useState<CodeDeps>()
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    if (!import.meta.env.DEV || !isDemoMode() || !enabled || !tag || !receiveCodes) return
    void import("../../dev/demoReceiveCode").then(({ demoCodeDeps, demoPayment }) => {
      setDemoDeps(demoCodeDeps(tag, receiveCodes))
      setPayment(demoPayment(location.search))
    })
  }, [enabled, tag, receiveCodes])
  const deps = demoDeps ?? walletDeps

  // One write at a time: two mints would show one code and leave the other's request behind.
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const run = useCallback(<T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(task, task)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    queue.current = next.catch(() => {})
    return next
  }, [])

  const load = useCallback(
    (read: (deps: CodeDeps) => Promise<ReceiveCode>) => {
      if (!deps) return
      void run(() => read(deps))
        .then((c) => {
          setFailed(false)
          setCode(c)
        })
        .catch((err) => {
          console.warn("[receive] code not minted:", err)
          setFailed(true)
        })
    },
    [deps, run],
  )
  const refresh = useCallback(() => load((d) => currentCode(d, now())), [load, now])

  // Each visit opens on a plain code, retried while it cannot be made.
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => load((d) => openCode(d, now())), [load, now])
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    if (!failed || code) return
    // eslint-disable-next-line local/timer-in-view -- ZKM-1941
    const timer = setTimeout(() => load((d) => openCode(d, now())), POLL_MS)
    return () => clearTimeout(timer)
  }, [failed, code, load, now])

  // A paid code never shows again: it is dropped at once and its replacement retried until minted.
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined)
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => () => clearTimeout(retry.current), [])
  const paid = useCallback(
    (paidCode: ReceiveCode, found: Omit<PaidCode, "hadAddress">) => {
      if (!deps) return
      setPayment({ ...found, hadAddress: !!paidCode.address })
      setCode(undefined)
      const replace = () =>
        void run(() => nextCode(deps, paidCode, now()))
          .then(setCode)
          .catch((err) => {
            console.warn("[receive] next code not minted, retrying:", err)
            // eslint-disable-next-line local/timer-in-view -- ZKM-1941
            retry.current = setTimeout(replace, POLL_MS)
          })
      replace()
    },
    [deps, run, now],
  )

  // Ethereum: the rail's record of the address. A funded record is the payment.
  const demo = import.meta.env.DEV && isDemoMode()
  const watched = useDepositWatch(session, code?.address && !payment && !demo ? code.address : null)
  const { record } = watched
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    if (code?.address && record && !isUnfundedSipaDeposit(record))
      paid(code, { via: "ethereum", amount: Number(record.amount) })
  }, [code, record, paid])

  // A code waiting for an address takes one when ready, and a stale one is replaced.
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    if (!code || payment || demo) return
    const replaceStale = () => {
      if (!code.address || codeIsStale(code, now(), deps?.requester)) refresh()
    }
    // eslint-disable-next-line local/timer-in-view -- ZKM-1941
    return session.page.pace.every(POLL_MS, replaceStale)
  }, [code, payment, demo, refresh, deps?.requester, session.page.pace, now])

  // Private: a receive carrying the code's request id pays it.
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    if (!code || payment) return
    return watchRequestPayment(code, {
      session,
      contacts: () => directory.current.contacts,
      onPaid: (found) => paid(code, found),
    })
  }, [code, payment, paid, session])

  const setAmount = useCallback(
    async (form: CodeForm) => {
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      if (!deps) throw new Error("wallet not ready")
      setCode(await run(() => setCodeAmount(deps, form, now())))
    },
    [deps, run, now],
  )
  const clearAmount = useCallback(async () => {
    if (!deps) return
    setCode(await run(() => clearCode(deps, now())))
  }, [deps, run, now])

  return {
    tag,
    code,
    payment,
    failed,
    ready: !!deps,
    setAmount,
    clearAmount,
    showCode: () => setPayment(undefined),
  }
}
