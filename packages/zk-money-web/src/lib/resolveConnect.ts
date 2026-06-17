// Orchestration for a name-less /connect | /request link: decode the inline
// CBOR packet (offline — no fetch, no decryption) and classify.
//
// Serverless v2: a NAMED link is resolved via the subdomain→gateway path in
// App.tsx and never reaches here, so this module is name-less only. There is no
// blob, no 404, and no single-use lifecycle: a decode failure is the sole
// failure mode and maps to a retriable `error`.

import { decodeInline as defaultDecodeInline } from "./handshakeInlineCodec"
import { classifyConnectPayload } from "./connectPacket"

export type ConnectResolution =
  | { kind: "embedded"; stealthAddress: `0x${string}` }
  | { kind: "download" }
  | { kind: "error" }

export interface ResolveConnectDeps {
  decodeInline: typeof defaultDecodeInline
}

export function resolveConnect(
  opts: {
    packet: string
    isRequest: boolean
    network: string
  },
  deps: ResolveConnectDeps = { decodeInline: defaultDecodeInline },
): ConnectResolution {
  const { packet, isRequest, network } = opts

  let decoded
  try {
    decoded = deps.decodeInline(packet)
  } catch {
    // Fail-closed: malformed/forged/oversized packet. Retriable error view.
    return { kind: "error" }
  }

  return classifyConnectPayload(decoded, { isRequest, network })
}
