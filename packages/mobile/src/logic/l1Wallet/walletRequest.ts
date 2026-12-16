/** What the page needs of the wallet the app connected: an EIP-1193 provider. */
export interface WalletProvider {
  request(args: { method: string; params?: unknown }): Promise<unknown>
}

/** EIP-1193's code for a provider that is connected to no chain. */
const DISCONNECTED = 4900
/** JSON-RPC's code for an error the wallet gave no code for. */
const INTERNAL = -32603

/**
 * The wallet's reply to the page's request, `{ method, params }` as JSON: `{ result }`, or
 * `{ error }` with the wallet's code, so the page can tell a refusal from a failure.
 */
export async function answerWalletRequest(
  provider: WalletProvider | undefined,
  body: string,
): Promise<string> {
  try {
    if (!provider) throw Object.assign(new Error("no wallet is connected"), { code: DISCONNECTED })
    const { method, params } = JSON.parse(body) as { method: string; params?: unknown }
    return JSON.stringify({ result: (await provider.request({ method, params })) ?? null })
  } catch (e) {
    const { code, message, data } = e as { code?: unknown; message?: unknown; data?: unknown }
    return JSON.stringify({
      error: {
        code: typeof code === "number" ? code : INTERNAL,
        message: typeof message === "string" ? message : String(e),
        ...(data !== undefined && { data }),
      },
    })
  }
}
