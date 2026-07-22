// Verbose debug logging, enabled with FAUCET_DEBUG=1 in the environment.

export function debugLog(label: string, data: Record<string, unknown>): void {
  const flag = process.env.FAUCET_DEBUG
  if (!flag || flag === "0" || flag === "false") return
  console.log(`[faucet:debug] ${label} ${JSON.stringify(data, null, 2)}`)
}
