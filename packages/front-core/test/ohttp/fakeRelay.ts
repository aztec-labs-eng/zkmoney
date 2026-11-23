import {
  type BhttpRequest,
  type GatewayKey,
  MEDIA_TYPE_RESPONSE,
  decapsulateRequest,
  decodeRequest,
  deriveGatewayKey,
  encodeResponse,
  serializeKeyConfigs,
} from "@obsidion/ohttp"

export type Target = (request: BhttpRequest) => {
  status: number
  headers?: [string, string][]
  body?: string
}

/** A relay that forwards each body to a gateway, which opens it and asks `target` for the answer. */
export async function fakeRelay(target: Target) {
  const key: GatewayKey = await deriveGatewayKey(1, crypto.getRandomValues(new Uint8Array(32)))
  const posts: { url: string; init: RequestInit }[] = []
  const fetchImpl: typeof fetch = async (input, init = {}) => {
    posts.push({ url: String(input), init })
    const opened = await decapsulateRequest([key], init.body as Uint8Array)
    const answer = target(decodeRequest(opened.request))
    const sealed = await opened.sealResponse(
      encodeResponse({
        status: answer.status,
        headers: answer.headers ?? [],
        content: new TextEncoder().encode(answer.body ?? ""),
        trailers: [],
      }),
    )
    return new Response(sealed, { status: 200, headers: { "content-type": MEDIA_TYPE_RESPONSE } })
  }
  return { keyConfigs: serializeKeyConfigs([key.config]), fetchImpl, posts }
}
