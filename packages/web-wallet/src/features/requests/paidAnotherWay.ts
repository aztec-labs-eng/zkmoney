import { REQUESTS_PATH } from "./nonContactView"

/**
 * Where a signed-in payer tells a request link's requester they paid another way, with the link's
 * fragment as its hash. It sits inside the wallet, whose messaging client sends the claim.
 */
export const PAID_ANOTHER_WAY_PATH = `${REQUESTS_PATH}/paid-another-way`

/** The flag a request link carries through sign-in when its payer asked to say they paid. */
const FLAG = "paid"
const ANOTHER = "another"

/** The link's page again, flagged, for sign-in to return to. */
export const paidAnotherWayReturn = (pathname: string, hash: string) =>
  `${pathname}?${FLAG}=${ANOTHER}${hash}`

export const asksPaidAnotherWay = (search: string) =>
  new URLSearchParams(search).get(FLAG) === ANOTHER
