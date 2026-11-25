import {
  type ContactDirectory,
  type Page,
  type ReceiveCode,
  type ReceiveCodes,
  type Requests,
  type Session,
  type Task,
  NO_SERVICE,
  serviceStatus,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useDepositWatch } from "../sipa/useDepositWatch"
import {
  clearCode,
  codeNeedsReplacing,
  currentCode,
  nextCode,
  openCode,
  setCodeAmount,
  type CodeDeps,
  type CodeForm,
} from "../../receive/receiveCode"
import {
  ethereumPayment,
  shownPayment,
  watchRequestPayment,
  type PaidCode,
} from "./watchRequestPayment"
import { walletCodeDeps } from "./walletCodeDeps"
import type { SipaAddresses } from "../deposit/sipaAddresses"
import type { sipaPipeline } from "../deposit/sipaTasks"

/** How often a failed or address-less code is retried. */
const POLL_MS = 10_000

/**
 * Receive's code and what paid it. Watches the address on Ethereum and the request id on private
 * transfers; a payment moves the code to the next ready address. The view passes the account's
 * contacts, and in the dev demo the code that stands in for the wallet's.
 */
export function useReceiveCode(
  session: Pick<
    Session,
    | "identity"
    | "sipaDeposits"
    | "receiveCodes"
    | "token"
    | "contractService"
    | "network"
    | "transfers"
    | "wake"
  > & {
    sipaAddresses: SipaAddresses | null
    sipaPipeline: ReturnType<typeof sipaPipeline> | null
    page: Pick<Page, "now" | "networkId" | "pace" | "platform">
    requests: Requests
    tasks: { sipaCheck: Task | null }
  },
  enabled: boolean,
  {
    contacts,
    demo,
  }: {
    contacts: ContactDirectory
    demo?: (tag: string, codes: ReceiveCodes) => Promise<{ deps: CodeDeps; payment?: PaidCode }>
  },
) {
  const identity = useStore(session.identity).value
  const tag = identity?.handle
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
  const directory = useRef(contacts)
  directory.current = contacts

  // Approval can land after the receipt shows, so `added` follows the contacts.
  const payment = useMemo(
    () => shownPayment(paidWith, contacts.contacts),
    [paidWith, contacts.contacts],
  )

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
  // Dev demo has no wallet; a production build passes none.
  const [demoDeps, setDemoDeps] = useState<CodeDeps>()
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    if (!demo || !enabled || !tag || !receiveCodes) return
    void demo(tag, receiveCodes).then(({ deps, payment }) => {
      setDemoDeps(deps)
      setPayment(payment)
    })
  }, [demo, enabled, tag, receiveCodes])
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
  const watched = useDepositWatch(session, code?.address && !payment && !demo ? code.address : null)
  const { record } = watched
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    const found = ethereumPayment(code, record)
    if (code && found) paid(code, found)
  }, [code, record, paid])

  // A code waiting for an address takes one when ready, and a stale one is replaced.
  // eslint-disable-next-line local/effect-hook -- ZKM-1941
  useEffect(() => {
    if (!code || payment || demo) return
    const replaceStale = () => {
      if (codeNeedsReplacing(code, now(), deps?.requester)) refresh()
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
