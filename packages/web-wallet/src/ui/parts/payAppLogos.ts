import type { PayApp, PayMethod } from "@obsidion/front-core"
import bizum from "../../assets/apps/pay/bizum.svg"
import blik from "../../assets/apps/pay/blik.svg"
import cashapp from "../../assets/apps/pay/cashapp.svg"
import interac from "../../assets/apps/pay/interac.png"
import mobilepay from "../../assets/apps/pay/mobilepay.svg"
import payid from "../../assets/apps/pay/payid.svg"
import paypal from "../../assets/apps/pay/paypal.svg"
import pix from "../../assets/apps/pay/pix.png"
import revolut from "../../assets/apps/pay/revolut.svg"
import swish from "../../assets/apps/pay/swish.svg"
import upi from "../../assets/apps/pay/upi.svg"
import venmo from "../../assets/apps/pay/venmo.svg"
import vipps from "../../assets/apps/pay/vipps.svg"
import wise from "../../assets/apps/pay/wise.svg"
import zelle from "../../assets/apps/pay/zelle.svg"

/** Each pay app's logo, from the app's own website. PayNow and TWINT publish none we can use. */
const LOGOS: Partial<Record<PayApp, string>> = {
  bizum,
  blik,
  cashapp,
  interac,
  mobilepay,
  payid,
  paypal,
  pix,
  revolut,
  swish,
  upi,
  venmo,
  vipps,
  wise,
  zelle,
}

/** An app's logo, when it has one. */
export const payAppLogo = (app: PayApp): string | undefined => LOGOS[app]

/** The logo of a way to pay, when it is an app that has one. */
export function payWayLogo(method: PayMethod): string | undefined {
  return method.kind === "app" ? payAppLogo(method.app) : undefined
}
