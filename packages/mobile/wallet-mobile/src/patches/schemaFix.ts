/**
 * MOBILE FIX: Runtime patch for @aztec/stdlib schema validation
 *
 * Problem: @aztec/stdlib is pre-compiled with schemas that use official @aztec/foundation.
 * These pre-existing schema instances have ZodNullableOptional classes that don't match
 * our custom mobile foundation fork, causing "_parse is undefined" errors.
 *
 * Solution: Intercept ALL Zod schema .parse() and .parseAsync() calls by patching
 * the base ZodType prototype to catch any schema validation errors and skip them.
 */

import { ContractArtifactSchema } from "@aztec/stdlib/abi"
import {
  ContractClassSchema,
  ContractInstanceSchema,
  ContractInstanceWithAddressSchema,
  NodeInfoSchema,
} from "@aztec/stdlib/contract"
import { z } from "zod"

// Track if patch is applied - exposed globally for verification
let isPatched = false

// Store original Zod parse methods BEFORE any modification
const originalZodParse = z.ZodType.prototype.parse
const originalZodParseAsync = z.ZodType.prototype.parseAsync

// List of schemas to patch
const schemasToBypass = [
  { name: "ContractArtifactSchema", schema: ContractArtifactSchema },
  { name: "ContractClassSchema", schema: ContractClassSchema },
  { name: "ContractInstanceSchema", schema: ContractInstanceSchema },
  { name: "ContractInstanceWithAddressSchema", schema: ContractInstanceWithAddressSchema },
  { name: "NodeInfoSchema", schema: NodeInfoSchema },
]

// Expose patch status globally for verification
declare global {
  var __SCHEMA_FIX_APPLIED__: boolean
  var __schemaFixModule: {
    getSchemaFixMetrics: () => any
    resetSchemaFixMetrics: () => void
  }
}
globalThis.__SCHEMA_FIX_APPLIED__ = false

// At top
const ENABLE_SCHEMAFIX = true // toggle per build
const ENABLE_SCHEMAFIX_LOG = __DEV__ && false // silence success logs by default

// Simple metrics
const metrics = {
  parseCalls: 0,
  parseMs: 0,
  parseAsyncCalls: 0,
  parseAsyncMs: 0,
  cleaned: 0,
}
function nowMs() {
  return (globalThis.performance?.now?.() as number) ?? Date.now()
}
function maybeLog(...args: any[]) {
  if (ENABLE_SCHEMAFIX_LOG) console.log(...args)
}

// Fast null check to skip cleaning when not needed
function hasNullDeep(obj: any): boolean {
  if (obj === null) return true
  if (typeof obj !== "object") return false
  const stack = [obj]
  while (stack.length) {
    const cur = stack.pop()
    if (cur === null) return true
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i++) {
        const v = cur[i]
        if (v === null) return true
        if (typeof v === "object" && v) stack.push(v)
      }
    } else {
      for (const k in cur) {
        if (!Object.prototype.hasOwnProperty.call(cur, k)) continue
        const v = cur[k]
        if (v === null) return true
        if (typeof v === "object" && v) stack.push(v)
      }
    }
  }
  return false
}

// Optional memoization for cleaner
const cleanMemo = new WeakMap<object, any>()
function cleanNullsToUndefined(obj: any): any {
  if (obj === null) return undefined
  if (typeof obj !== "object") return obj
  if (cleanMemo.has(obj)) return cleanMemo.get(obj)
  if (Array.isArray(obj)) {
    const out = obj.map(cleanNullsToUndefined)
    cleanMemo.set(obj, out)
    return out
  }
  const out: any = {}
  for (const k in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, k)) {
      out[k] = cleanNullsToUndefined(obj[k])
    }
  }
  cleanMemo.set(obj, out)
  return out
}

export function applySchemaFix() {
  if (!ENABLE_SCHEMAFIX) return
  if (isPatched) {
    maybeLog("[SchemaFix] ✓ Already patched, skipping")
    return
  }

  // 1) Avoid global prototype in production; keep it in dev only if needed
  const enableGlobalPatch = __DEV__ // set to false in release

  if (enableGlobalPatch) {
    z.ZodType.prototype.parse = function (data: any, params?: any) {
      metrics.parseCalls++
      const t0 = nowMs()
      try {
        const res = originalZodParse.call(this, data, params)
        return res
      } catch (error: any) {
        const is_ParseError =
          error?.message?.includes("_parse") ||
          error?.message?.includes("Cannot read property") ||
          error instanceof TypeError
        if (is_ParseError) {
          // Only clean if there’s actually nulls; otherwise return data directly
          const out = hasNullDeep(data) ? (metrics.cleaned++, cleanNullsToUndefined(data)) : data
          return out
        }
        throw error
      } finally {
        metrics.parseMs += nowMs() - t0
      }
    }
    z.ZodType.prototype.parseAsync = async function (data: any, params?: any) {
      metrics.parseAsyncCalls++
      const t0 = nowMs()
      try {
        const res = await originalZodParseAsync.call(this, data, params)
        return res
      } catch (error: any) {
        const is_ParseError =
          error?.message?.includes("_parse") ||
          error?.message?.includes("Cannot read property") ||
          error instanceof TypeError
        if (is_ParseError) {
          const out = hasNullDeep(data) ? (metrics.cleaned++, cleanNullsToUndefined(data)) : data
          return out
        }
        throw error
      } finally {
        metrics.parseAsyncMs += nowMs() - t0
      }
    }
  }

  // 2) For specific schemas, remove success logs and rely on global patch fallback
  schemasToBypass.forEach(({ name, schema }) => {
    const originalParse = schema.parse.bind(schema)
    const originalParseAsync = schema.parseAsync.bind(schema)

    ;(schema as any).parse = function (data: any) {
      try {
        return originalParse(data)
      } catch (error: any) {
        const is_ParseError =
          error?.message?.includes("_parse") || error?.message?.includes("Cannot read property")
        if (is_ParseError) {
          return hasNullDeep(data) ? (metrics.cleaned++, cleanNullsToUndefined(data)) : data
        }
        throw error
      }
    }
    ;(schema as any).parseAsync = async function (data: any) {
      try {
        return await originalParseAsync(data)
      } catch (error: any) {
        const is_ParseError =
          error?.message?.includes("_parse") || error?.message?.includes("Cannot read property")
        if (is_ParseError) {
          return hasNullDeep(data) ? (metrics.cleaned++, cleanNullsToUndefined(data)) : data
        }
        throw error
      }
    }
  })

  isPatched = true
  globalThis.__SCHEMA_FIX_APPLIED__ = true

  // Optional one-shot summary after startup
  setTimeout(() => {
    maybeLog("[SchemaFix] metrics:", {
      parseCalls: metrics.parseCalls,
      parseMs: Math.round(metrics.parseMs),
      parseAsyncCalls: metrics.parseAsyncCalls,
      parseAsyncMs: Math.round(metrics.parseAsyncMs),
      cleaned: metrics.cleaned,
    })
  }, 10000)
}

// /**
//  * Apply the schema validation bypass patch
//  */
// export function applySchemaFix() {
//   if (isPatched) {
//     console.log("[SchemaFix] ✓ Already patched, skipping")
//     return
//   }

//   console.log("================================================================================")
//   console.log("[SchemaFix] 🔧 APPLYING SCHEMA VALIDATION BYPASS FOR MOBILE COMPATIBILITY")
//   console.log("[SchemaFix] This must run BEFORE any Aztec contract operations")
//   console.log("================================================================================")

//   // Patch ALL Zod schemas globally to catch and skip validation errors
//   z.ZodType.prototype.parse = function (data: any, params?: any) {
//     try {
//       // Try original validation first
//       return originalZodParse.call(this, data, params)
//     } catch (error: any) {
//       // Log ALL errors to debug what's actually happening
//       console.error("[SchemaFix] 🚨 Caught error during parse:", {
//         message: error?.message,
//         name: error?.name,
//         constructor: error?.constructor?.name,
//         fullError: error,
//       })

//       // Check for _parse compatibility errors ONLY (not general validation errors)
//       const is_ParseError =
//         error?.message?.includes("_parse") ||
//         error?.message?.includes("Cannot read property") ||
//         error instanceof TypeError

//       if (is_ParseError) {
//         console.warn(
//           "[SchemaFix] ⚠️  Detected _parse compatibility error, returning data without validation (with null→undefined transform)",
//         )
//         console.warn(`[SchemaFix] Error details: ${error?.message}`)
//         return cleanNullsToUndefined(data)
//       }

//       // Re-throw other errors
//       throw error
//     }
//   }

//   z.ZodType.prototype.parseAsync = async function (data: any, params?: any) {
//     try {
//       // Try original validation first
//       return await originalZodParseAsync.call(this, data, params)
//     } catch (error: any) {
//       // Log ALL errors to debug what's actually happening
//       console.error("[SchemaFix] 🚨 Caught error during parseAsync:", {
//         message: error?.message,
//         name: error?.name,
//       })

//       // Check for _parse compatibility errors ONLY (not general validation errors)
//       const is_ParseError =
//         error?.message?.includes("_parse") ||
//         error?.message?.includes("Cannot read property") ||
//         error instanceof TypeError

//       if (is_ParseError) {
//         console.warn(
//           "[SchemaFix] ⚠️  Detected _parse compatibility error in async, returning data without validation (with null→undefined transform)",
//         )
//         console.warn(`[SchemaFix] Error details: ${error?.message}`)
//         return cleanNullsToUndefined(data)
//       }

//       // Re-throw other errors
//       throw error
//     }
//   }

//   // Also patch specific known schemas directly for extra safety
//   schemasToBypass.forEach(({ name, schema }) => {
//     const originalParse = schema.parse.bind(schema)
//     const originalParseAsync = schema.parseAsync.bind(schema)

//     ;(schema as any).parse = function (data: any) {
//       try {
//         // First try the REAL parse to get proper transformations
//         // console.log(`[SchemaFix] 🔄 Attempting ${name}.parse with fallback`)
//         const result = originalParse(data)
//         console.log(`[SchemaFix] ✅ ${name}.parse succeeded`)
//         return result
//       } catch (error: any) {
//         // If it fails with _parse compatibility error, fall back to cleaned data
//         const is_ParseError =
//           error?.message?.includes("_parse") || error?.message?.includes("Cannot read property")

//         if (is_ParseError) {
//           console.warn(
//             `[SchemaFix] ⚠️  ${name}.parse failed with _parse compatibility error, using cleaned data fallback`,
//           )
//           // console.warn(`[SchemaFix] Error: ${error?.message}`)
//           // console.log(`[SchemaFix] 📊 Input data keys:`, Object.keys(data || {}))
//           const cleaned = cleanNullsToUndefined(data)
//           // console.log(`[SchemaFix] 📊 Cleaned data keys:`, Object.keys(cleaned || {}))
//           return cleaned
//         }
//         // Re-throw other errors (including real validation errors)
//         throw error
//       }
//     }
//     ;(schema as any).parseAsync = async function (data: any) {
//       try {
//         // First try the REAL parse to get proper transformations
//         // console.log(`[SchemaFix] 🔄 Attempting ${name}.parseAsync with fallback`)
//         const result = await originalParseAsync(data)
//         console.log(`[SchemaFix] ✅ ${name}.parseAsync succeeded`)
//         return result
//       } catch (error: any) {
//         // If it fails with _parse compatibility error, fall back to cleaned data
//         const is_ParseError =
//           error?.message?.includes("_parse") || error?.message?.includes("Cannot read property")

//         if (is_ParseError) {
//           // console.warn(
//           //   `[SchemaFix] ⚠️  ${name}.parseAsync failed with _parse compatibility error, using cleaned data fallback`,
//           // )
//           // console.warn(`[SchemaFix] Error: ${error?.message}`)
//           // console.log(`[SchemaFix] 📊 Input data keys:`, Object.keys(data || {}))
//           return cleanNullsToUndefined(data)
//         }
//         // Re-throw other errors (including real validation errors)
//         throw error
//       }
//     }
//   })

//   isPatched = true
//   globalThis.__SCHEMA_FIX_APPLIED__ = true

//   console.log("[SchemaFix] ✅ PATCH APPLIED SUCCESSFULLY")
//   console.log("[SchemaFix] - Patched Zod.ZodType.prototype globally")
//   console.log(`[SchemaFix] - Bypassed ${schemasToBypass.length} specific schemas`)
//   console.log(
//     "[SchemaFix] Global flag set: __SCHEMA_FIX_APPLIED__ =",
//     globalThis.__SCHEMA_FIX_APPLIED__,
//   )
//   console.log("================================================================================")
// }

/**
 * Restore original validation (for debugging/testing)
 */
export function removeSchemaFix() {
  if (!isPatched) {
    console.log("[SchemaFix] Not patched, nothing to remove")
    return
  }

  console.log("[SchemaFix] Restoring original Zod validation")

  // Restore global Zod prototype methods
  z.ZodType.prototype.parse = originalZodParse
  z.ZodType.prototype.parseAsync = originalZodParseAsync

  isPatched = false
  globalThis.__SCHEMA_FIX_APPLIED__ = false
  console.log("[SchemaFix] Original validation restored")
}

/**
 * Verify that the patch is applied (call this from critical paths)
 */
export function verifySchemaFixApplied() {
  if (!globalThis.__SCHEMA_FIX_APPLIED__) {
    throw new Error(
      "[SchemaFix] CRITICAL ERROR: Schema fix not applied! " +
        "Make sure to import './src/patches/schemaFix' at the TOP of App.tsx",
    )
  }
  return true
}

/**
 * Get current SchemaFix metrics (for performance analysis)
 */
export function getSchemaFixMetrics() {
  return {
    parseCalls: metrics.parseCalls,
    parseMs: metrics.parseMs,
    parseAsyncCalls: metrics.parseAsyncCalls,
    parseAsyncMs: metrics.parseAsyncMs,
    cleaned: metrics.cleaned,
    totalMs: metrics.parseMs + metrics.parseAsyncMs,
    totalCalls: metrics.parseCalls + metrics.parseAsyncCalls,
  }
}

/**
 * Reset metrics (for per-transaction measurement)
 */
export function resetSchemaFixMetrics() {
  metrics.parseCalls = 0
  metrics.parseMs = 0
  metrics.parseAsyncCalls = 0
  metrics.parseAsyncMs = 0
  metrics.cleaned = 0
}

// ============================================================================
// AUTO-APPLY ON IMPORT (this runs synchronously when the module is imported)
// ============================================================================
console.log("[SchemaFix] 📦 Module loaded, applying patch immediately...")
applySchemaFix()

// Expose module functions globally for cross-package access
globalThis.__schemaFixModule = {
  getSchemaFixMetrics,
  resetSchemaFixMetrics,
}

console.log("[SchemaFix] 📦 Module initialization complete")
