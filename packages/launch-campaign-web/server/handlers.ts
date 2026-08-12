// All /api route handlers; the apiRoutes table in server/app.ts mounts them.
import {
  createError,
  defineEventHandler,
  getRouterParam,
  setResponseStatus,
  toWebRequest,
} from "h3"
import { useAuth } from "./auth"

export const authCatchall = defineEventHandler((event) => {
  return useAuth(event).handler(toWebRequest(event))
})

export const meGet = defineEventHandler(async (event) => {
  const session = await useAuth(event).api.getSession({ headers: event.headers })
  if (!session) throw createError({ statusCode: 401, statusMessage: "Unauthorized" })
  return {
    user: session.user,
    session: {
      id: session.session.id,
      createdAt: session.session.createdAt,
      expiresAt: session.session.expiresAt,
    },
  }
})

// Invite endpoints are routing skeletons: the paths are load-bearing (the
// deployed-runtime tests pin them) but invite storage lands with ULT-453,
// so they answer 501 with the parsed token.
export const inviteGet = defineEventHandler((event) => {
  setResponseStatus(event, 501)
  return { error: "not_implemented", token: getRouterParam(event, "token") }
})

export const inviteAcceptPost = defineEventHandler((event) => {
  setResponseStatus(event, 501)
  return { error: "not_implemented", token: getRouterParam(event, "token") }
})
