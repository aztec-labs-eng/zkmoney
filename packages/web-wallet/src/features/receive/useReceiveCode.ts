import {
  CODE_ADDRESS_MAX_AGE_MS,
  codeIsStale,
  createReceiveCodeService,
  isUnfundedSipaDeposit,
  payerAddedToContacts,
  randomCodeRequestId,
  receiveCodeId,
  watchRequestPayment,
  WalletError,
  type CodeDeps,
  type CodeForm,
  type CodePayment,
  type PaidCode,
  type ReceiveCode,
  type ReceiveCodeService,
  useStore,
  NO_SERVICE,
  serviceStatus,
} from "@obsidion/front-core"
import { useContactDirectory } from "../../session/contacts"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { isDemoMode } from "../../dev/demoFlag"
import { useSession } from "../../session/session"
import { useDepositWatch } from "../sipa/useDepositWatch"
import { createAndStoreRequestLink, requestLinkOrigin } from "../requests/requestLinkCreation"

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
    if (!enabled || !tag || !rollupAddress || !built || !token || !sipaAddresses || !receiveCodes)
      return null
    return {
      codes: receiveCodes,
      id: receiveCodeId(rollupAddress, tag),
      requester: identity?.address,
      readyAddress: () =>
        sipaAddresses.readyAddress(CODE_ADDRESS_MAX_AGE_MS).catch((err) => {
          console.warn("[receive] no ready address:", err)
          return null
        }),
      mint: async (args) => {
        const info = await (await token.ready()).fetchTokenInformation()
        return createAndStoreRequestLink(
          {
            requestId: randomCodeRequestId(),
            compact: true,
            requesterTag: tag,
            requesterAddress: identity?.address,
            tokenAddress: info.address,
            tokenDecimals: info.decimals,
            tokenSymbol: info.symbol,
            networkId: rollupAddress,
            baseUrl: requestLinkOrigin(session.network),
            ...args,
          },
          requests,
          async (sipa) => (await sipaDeposits.get(sipa))?.origin,
        )
      },
      cancel: (requestId) => requests.cancel(requestId),
      paid: async (code) => {
        const saved = (await requests.all()).find((r) => r.id === code.requestId)
        if (saved?.status === "fulfilled") return true
        if (!code.address) return false
        const record = await sipaDeposits.get(code.address)
        return !!record && !isUnfundedSipaDeposit(record)
      },
    }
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
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (!import.meta.env.DEV || !isDemoMode() || !enabled || !tag || !receiveCodes) return
    void import("../../dev/demoReceiveCode").then(({ demoCodeDeps, demoPayment }) => {
      setDemoDeps(demoCodeDeps(tag, receiveCodes))
      setPayment(demoPayment(location.search))
    })
  }, [enabled, tag, receiveCodes])
  const deps = demoDeps ?? walletDeps
  const service = useMemo(() => (deps ? createReceiveCodeService(deps) : null), [deps])

  // One write at a time: two mints would show one code and leave the other's request behind.
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const run = useCallback(<T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(task, task)
    queue.current = next.catch(() => {})
    return next
  }, [])

  const load = useCallback(
    (read: (codes: ReceiveCodeService) => Promise<ReceiveCode>) => {
      if (!service) return
      void run(() => read(service))
        .then((c) => {
          setFailed(false)
          setCode(c)
        })
        .catch((err) => {
          console.warn("[receive] code not minted:", err)
          setFailed(true)
        })
    },
    [service, run],
  )
  const refresh = useCallback(() => load((codes) => codes.current(Date.now())), [load])

  // Each visit opens on a plain code, retried while it cannot be made.
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => load((codes) => codes.open(Date.now())), [load])
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (!failed || code) return
    // eslint-disable-next-line local/timer-in-view -- ZKM-1806
    const timer = setTimeout(() => load((codes) => codes.open(Date.now())), POLL_MS)
    return () => clearTimeout(timer)
  }, [failed, code, load])

  // A paid code never shows again: it is dropped at once and its replacement retried until minted.
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined)
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => () => clearTimeout(retry.current), [])
  const paid = useCallback(
    (paidCode: ReceiveCode, found: Omit<PaidCode, "hadAddress">) => {
      if (!service) return
      setPayment({ ...found, hadAddress: !!paidCode.address })
      setCode(undefined)
      const replace = () =>
        void run(() => service.next(paidCode, Date.now()))
          .then(setCode)
          .catch((err) => {
            console.warn("[receive] next code not minted, retrying:", err)
            // eslint-disable-next-line local/timer-in-view -- ZKM-1806
            retry.current = setTimeout(replace, POLL_MS)
          })
      replace()
    },
    [service, run],
  )

  // Ethereum: the rail's record of the address. A funded record is the payment.
  const demo = import.meta.env.DEV && isDemoMode()
  const watched = useDepositWatch(code?.address && !payment && !demo ? code.address : null)
  const { record } = watched
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (code?.address && record && !isUnfundedSipaDeposit(record))
      paid(code, { via: "ethereum", amount: Number(record.amount) })
  }, [code, record, paid])

  // A code waiting for an address takes one when ready, and a stale one is replaced.
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    if (!code || payment || demo) return
    const replaceStale = () => {
      if (!code.address || codeIsStale(code, Date.now(), deps?.requester)) refresh()
    }
    // eslint-disable-next-line local/timer-in-view -- ZKM-1707
    return session.page.pace.every(POLL_MS, replaceStale)
  }, [code, payment, demo, refresh, deps?.requester, session.page.pace])

  // Private: a receive carrying the code's request id pays it.
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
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
      if (!service) throw new WalletError("wallet.notReady", "wallet not ready")
      setCode(await run(() => service.setAmount(form, Date.now())))
    },
    [service, run],
  )
  const clearAmount = useCallback(async () => {
    if (!service) return
    setCode(await run(() => service.clear(Date.now())))
  }, [service, run])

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
