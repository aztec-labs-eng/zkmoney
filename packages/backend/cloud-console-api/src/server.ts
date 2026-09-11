import { timingSafeEqual } from "node:crypto"
import { resolve } from "node:path"
import express, {
  type Request,
  type Response,
  type NextFunction,
  type RequestHandler,
} from "express"
import rateLimit from "express-rate-limit"
import type { CloudConsoleQuery, CloudConsoleSession } from "@obsidion/core/types"
import {
  Sessions,
  clearCookie,
  localReturnPath,
  SESSION_COOKIE,
  TRANSACTION_COOKIE,
} from "./auth/session.js"
import type { GoogleLogin } from "./auth/google.js"
import type { TransactionStore } from "./auth/transactions.js"
import type { Registry } from "./registry.js"
import { ConsoleError } from "./sources/types.js"

export interface AuditEvent {
  event: "request"
  time: string
  viewer: string | null
  environment: string | null
  source: string | null
  action: string
  recordId: string | null
  outcome: string
  durationMs: number
}
export interface ServerDependencies {
  origin: string
  sessions: Sessions
  login: Pick<GoogleLogin, "begin" | "complete">
  transactions: TransactionStore
  registry: Registry
  audit: (event: AuditEvent) => void
  staticDir?: string
}
const asyncRoute =
  (handler: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    void handler(req, res).catch(next)
  }

export function createConsoleApp(deps: ServerDependencies) {
  const origin = new URL(deps.origin)
  if (origin.protocol !== "https:" || origin.origin !== deps.origin)
    throw new Error("Console origin must be an exact HTTPS origin")
  const app = express()
  app.disable("x-powered-by")
  app.disable("etag")
  app.set("query parser", "simple")
  app.set("trust proxy", 2)
  app.use((_req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    })
    next()
  })
  app.get("/health", (_req, res) => res.json({ status: "ok" }))
  app.use(["/api", "/auth"], (_req, res, next) => {
    const started = performance.now()
    res.locals.action = "unknown"
    res.once("finish", () =>
      deps.audit({
        event: "request",
        time: new Date().toISOString(),
        viewer: res.locals.session?.subject ?? null,
        environment: res.locals.environment ?? null,
        source: res.locals.source ?? null,
        action: res.locals.action,
        recordId: res.locals.recordId ?? null,
        outcome: res.locals.outcome ?? (res.statusCode < 400 ? "ok" : "refused"),
        durationMs: Math.round(performance.now() - started),
      }),
    )
    next()
  })
  const action =
    (value: string): RequestHandler =>
    (_req, res, next) => {
      res.locals.action = value
      next()
    }
  const requireSession: RequestHandler = (req, res, next) => {
    void deps.sessions.read(req).then((session) => {
      res.locals.session = session
      next()
    }, next)
  }
  const sameOrigin: RequestHandler = (req, res, next) => {
    const session = res.locals.session as CloudConsoleSession
    const actual = req.get("x-csrf-token") ?? ""
    const expected = session.csrfToken
    if (
      req.get("origin") !== deps.origin ||
      req.get("sec-fetch-site") === "cross-site" ||
      Buffer.byteLength(actual) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
    )
      return next(new ConsoleError("forbidden", 403))
    next()
  }
  const loginLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: "unavailable" }),
  })
  app.get(
    "/auth/google",
    action("login"),
    loginLimit,
    asyncRoute(async (req, res) => {
      if (Object.keys(req.query).some((key) => key !== "returnTo"))
        throw new ConsoleError("invalid_query")
      const started = await deps.login.begin(localReturnPath(req.query.returnTo))
      await deps.sessions.setTransaction(started.transaction, res)
      res.redirect(302, started.url.toString())
    }),
  )
  app.get(
    "/auth/google/callback",
    action("callback"),
    loginLimit,
    asyncRoute(async (req, res) => {
      clearCookie(res, TRANSACTION_COOKIE)
      try {
        const transaction = await deps.sessions.transaction(req)
        if (
          typeof req.query.state !== "string" ||
          req.query.state !== transaction.state ||
          !(await deps.transactions.consume(transaction.state, transaction.exp))
        )
          throw new ConsoleError("forbidden", 403)
        const identity = await deps.login.complete(
          new URL(req.originalUrl, deps.origin),
          transaction,
        )
        await deps.sessions.issue(identity, res)
        res.locals.session = { subject: identity.sub }
        res.redirect(302, transaction.returnTo)
      } catch (error) {
        const code =
          error instanceof ConsoleError && ["unauthenticated", "forbidden"].includes(error.code)
            ? error.code
            : "unavailable"
        res.locals.outcome = code
        res.redirect(303, `/?error=${code}`)
      }
    }),
  )
  app.post("/auth/logout", action("logout"), requireSession, sameOrigin, (_req, res) => {
    clearCookie(res, SESSION_COOKIE)
    res.status(204).end()
  })
  app.use("/api", requireSession)
  app.get("/api/v1/session", action("session"), (_req, res) => res.json(res.locals.session))
  const readLimit = rateLimit({
    windowMs: 60_000,
    limit: 180,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: (_req, res) => res.locals.session.subject,
    handler: (_req, res) => res.status(429).json({ error: "unavailable" }),
  })
  app.use("/api", readLimit)
  app.get(
    "/api/v1/environments",
    action("environments"),
    asyncRoute(async (_req, res) => res.json(await deps.registry.environments())),
  )
  const prefix = "/api/v1/environments/:environmentId/sources"
  const authorize: RequestHandler = (req, res, next) => {
    try {
      deps.registry.sources(String(req.params.environmentId))
      res.locals.environment = String(req.params.environmentId)
      if (req.params.sourceId !== undefined) {
        if (
          !deps.registry
            .sources(String(req.params.environmentId))
            .some((source) => source.id === req.params.sourceId)
        )
          throw new ConsoleError("not_found", 404)
        res.locals.source = String(req.params.sourceId)
      }
      next()
    } catch (error) {
      next(error)
    }
  }
  app.get(prefix, action("sources"), authorize, (req, res) =>
    res.json(deps.registry.sources(String(req.params.environmentId))),
  )
  const data = prefix + "/:sourceId"
  app.get(
    data + "/records",
    action("list"),
    authorize,
    asyncRoute(async (req, res) => {
      if (req.query.search !== undefined) throw new ConsoleError("invalid_query")
      const query = { ...req.query } as CloudConsoleQuery
      if (req.query.limit !== undefined)
        query.limit =
          typeof req.query.limit === "string" && /^\d+$/.test(req.query.limit)
            ? Number(req.query.limit)
            : NaN
      res.json(
        await deps.registry.use(res.locals.environment, res.locals.source, (source) =>
          source.list(query),
        ),
      )
    }),
  )
  const json = express.json({ limit: "16kb", strict: true })
  for (const operation of ["search", "summary"] as const)
    app.post(
      data + "/" + operation,
      action(operation),
      authorize,
      sameOrigin,
      json,
      asyncRoute(async (req, res) => {
        if (Object.keys(req.query).length || !req.is("application/json"))
          throw new ConsoleError("invalid_query")
        res.json(
          await deps.registry.use<unknown>(res.locals.environment, res.locals.source, (source) =>
            operation === "search" ? source.list(req.body) : source.summarize(req.body),
          ),
        )
      }),
    )
  app.get(
    data + "/records/:id",
    action("detail"),
    authorize,
    asyncRoute(async (req, res) => {
      const id = String(req.params.id)
      if (Object.keys(req.query).length) throw new ConsoleError("invalid_query")
      if (/^[1-9][0-9]{0,18}$/.test(id)) res.locals.recordId = id
      const record = await deps.registry.use(res.locals.environment, res.locals.source, (source) =>
        source.get(id),
      )
      if (!record) throw new ConsoleError("not_found", 404)
      res.json(record)
    }),
  )
  app.use(["/api", "/auth"], (_req, _res, next) => next(new ConsoleError("not_found", 404)))
  if (deps.staticDir) {
    app.use(
      express.static(deps.staticDir, {
        etag: false,
        lastModified: false,
        cacheControl: false,
        index: false,
        dotfiles: "deny",
      }),
    )
    app.get("*", (_req, res) =>
      res.sendFile(resolve(deps.staticDir!, "index.html"), {
        cacheControl: false,
        lastModified: false,
      }),
    )
  }
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const bodyError = error as { type?: unknown; status?: unknown; statusCode?: unknown }
    const type = bodyError?.type
    const invalidBody =
      [bodyError?.status, bodyError?.statusCode].some(
        (status) => typeof status === "number" && status >= 400 && status < 500,
      ) ||
      (typeof type === "string" &&
        (type.startsWith("entity.") ||
          type === "charset.unsupported" ||
          type === "encoding.unsupported"))
    const failure =
      error instanceof ConsoleError
        ? error
        : new ConsoleError(
            invalidBody ? "invalid_query" : "internal_error",
            invalidBody ? 400 : 500,
          )
    res.locals.outcome = failure.code
    res.status(failure.status).json({ error: failure.code })
  })
  return app
}
