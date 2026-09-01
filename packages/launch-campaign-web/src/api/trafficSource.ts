/**
 * Server side of traffic-source capture (ULT-775): read the lcw_src cookie at sign-up and stamp
 * the closed taxonomy value onto the user row, beside referred_by_invite_code. Anything outside
 * the vocabulary is dropped — a null column means direct/unknown, so raw strings never land.
 */
import {
  SOURCE_COOKIE_NAME,
  isTrafficSource,
  type TrafficSource,
} from "../../lib/traffic-source/constants"
import { dbRun, type Db } from "./db"

export function sourceFromCookieHeader(cookieHeader: string | null): TrafficSource | null {
  if (!cookieHeader) return null
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${SOURCE_COOKIE_NAME}=([^;]+)`))
  const value = match ? match[1] : null
  return isTrafficSource(value) && value !== "direct" ? value : null
}

export async function recordSignupSource(
  db: Db,
  userId: string,
  source: TrafficSource | null,
): Promise<void> {
  if (!source) return
  await dbRun(db, `update "user" set "signup_source" = ? where "id" = ?`, [source, userId])
}
