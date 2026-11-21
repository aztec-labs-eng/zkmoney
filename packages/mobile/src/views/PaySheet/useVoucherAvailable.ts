import type { EngineClient } from "../../logic/engineClient/engineClient"
import { useEffect, useState } from "react"

/**
 * Whether a paylink made now can carry a voucher, read from the page each time `asked` turns true,
 * as the web wallet reads it on its Send page and its review sheet. Undefined until the page
 * answers; a failed read is no voucher.
 */
export function useVoucherAvailable(engine: EngineClient, asked: boolean): boolean | undefined {
  const [voucher, setVoucher] = useState<boolean>()
  useEffect(() => {
    if (!asked) return
    let current = true
    setVoucher(undefined)
    void engine.request("voucherAvailable", null).then((reply) => {
      if (current) setVoucher(reply.ok && reply.value)
    })
    return () => {
      current = false
    }
  }, [engine, asked])
  return voucher
}

/** Which wording to show, without a voucher then with one: none while the page checks. */
export function shownVariant(voucher: boolean | undefined): number | undefined {
  return voucher === undefined ? undefined : Number(voucher)
}
