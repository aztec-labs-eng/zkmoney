import type { Address } from "viem"
import type { SipaDepositGateway } from "./sipaGateway"

const PUBLISH_POLL_MS = 10_000

export function untilAddressPublished(
  gateway: Pick<SipaDepositGateway, "addressPublished">,
  tag: string,
  address: Address,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    if (signal.aborted) return stop()
    signal.addEventListener("abort", stop, { once: true })
    const poll = () => {
      timer = setTimeout(async () => {
        const published = await gateway.addressPublished(tag, address).catch(() => false)
        if (signal.aborted) return
        if (!published) return poll()
        signal.removeEventListener("abort", stop)
        resolve()
      }, PUBLISH_POLL_MS)
    }
    poll()
  })
}
