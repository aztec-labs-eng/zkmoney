/**
 * The control routes of a card sandbox, or of a dev tier's provider simulator (`/sandbox/...`):
 * the Sandbox tools' decision, purchase, settlement and refund, and `GET /sandbox/l2`, the public
 * values a card vault needs. The simulator asks for HTTP Basic. The person types its user and
 * password in the Sandbox tools; the page keeps them in memory until it reloads, and no build or
 * store carries them.
 */
import { WalletError, type CardControl as CardControlPort } from "@obsidion/front-core"
import type { CardConfig } from "../config/env"

/** The dev server's mount of the control routes, for a profile's local sandbox. */
const CONTROL_MOUNT = "/svc/card-control"

/** What `GET /sandbox/l2` gives on the Aztec L2. None of it is secret. */
export interface CardL2Info {
  l2: "aztec"
  registry: string
  cardService: string
  token: string
  vaultClassId: string
  providerId: number
  keyStore: { keyId: string; publicKeyPem: string }
}

export interface CardControl extends CardControlPort {
  /** The public values of the card service's L2. Fails unless the services are on the Aztec L2. */
  l2(): Promise<CardL2Info>
}

export function cardControl(
  card: Pick<CardConfig, "controlUrl" | "controlBasic">,
  deps: { fetch?: typeof globalThis.fetch } = {},
): CardControl {
  const origin = card.controlUrl ?? CONTROL_MOUNT
  const send = deps.fetch ?? ((input, init) => fetch(input, init))
  /** The simulator's `user:password`, which the person typed. Memory only. */
  let typedBasic: string | undefined
  const credentials = () => typedBasic

  const headers = (): Record<string, string> => {
    if (!card.controlBasic) return {}
    const pair = credentials()
    if (!pair)
      throw new WalletError(
        "card.vaultsUnavailable",
        "type the provider simulator's user and password in the Sandbox tools first",
      )
    return { Authorization: `Basic ${btoa(pair)}` }
  }

  const request = async (method: string, path: string, body?: object) => {
    const response = await send(`${origin}${path}`, {
      method,
      headers:
        body === undefined ? headers() : { ...headers(), "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    if (response.status === 401 && card.controlBasic) {
      // The credentials are wrong: the next try asks for them again.
      typedBasic = undefined
    }
    if (!response.ok)
      throw new WalletError("unknown", `${path} answered ${response.status} ${text}`)
    return JSON.parse(text) as Record<string, unknown>
  }

  return {
    needsCredentials: () => card.controlBasic === true && !credentials(),
    setCredentials(user, password) {
      typedBasic = `${user}:${password}`
    },
    post: (path, body) => request("POST", path, body),
    async l2() {
      const info = (await request("GET", "/sandbox/l2")) as Partial<CardL2Info> & { l2?: string }
      if (info.l2 !== "aztec" || !info.keyStore?.publicKeyPem)
        throw new WalletError(
          "card.vaultsUnavailable",
          `the card services are on the L2 "${String(info.l2)}", which has no vault on a chain`,
        )
      return info as CardL2Info
    },
  }
}
