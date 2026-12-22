export const e2ePaylinkGraceSeconds = import.meta.env.VITE_E2E_PAYLINK_GRACE_SECONDS as
  | string
  | undefined

export const proveTxPerfLogsEnabled = import.meta.env.VITE_PROVE_TX_PERF_LOGS === "true"

export const zkMoneyLinkHostEnabled = import.meta.env.VITE_ZK_MONEY_LINK_HOST === "true"

export const etherfiEntryShown = false
