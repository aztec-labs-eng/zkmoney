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
}
globalThis.__SCHEMA_FIX_APPLIED__ = false

/**
 * Helper function to recursively convert null to undefined
 * This mimics the behavior of ZodNullableOptional which the schemas use
 */
function cleanNullsToUndefined(obj: any): any {
  if (obj === null) {
    return undefined
  }

  if (Array.isArray(obj)) {
    return obj.map(cleanNullsToUndefined)
  }

  if (typeof obj === "object" && obj !== null) {
    const cleaned: any = {}
    for (const key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        cleaned[key] = cleanNullsToUndefined(obj[key])
      }
    }
    return cleaned
  }

  return obj
}

/**
 * Apply the schema validation bypass patch
 */
export function applySchemaFix() {
  if (isPatched) {
    console.log("[SchemaFix] ✓ Already patched, skipping")
    return
  }

  console.log("================================================================================")
  console.log("[SchemaFix] 🔧 APPLYING SCHEMA VALIDATION BYPASS FOR MOBILE COMPATIBILITY")
  console.log("[SchemaFix] This must run BEFORE any Aztec contract operations")
  console.log("================================================================================")

  // Patch ALL Zod schemas globally to catch and skip validation errors
  z.ZodType.prototype.parse = function (data: any, params?: any) {
    try {
      // Try original validation first
      return originalZodParse.call(this, data, params)
    } catch (error: any) {
      // Log ALL errors to debug what's actually happening
      console.error("[SchemaFix] 🚨 Caught error during parse:", {
        message: error?.message,
        name: error?.name,
        constructor: error?.constructor?.name,
        fullError: error,
      })

      // Check for _parse compatibility errors ONLY (not general validation errors)
      const is_ParseError =
        error?.message?.includes("_parse") ||
        error?.message?.includes("Cannot read property") ||
        error instanceof TypeError

      if (is_ParseError) {
        console.warn(
          "[SchemaFix] ⚠️  Detected _parse compatibility error, returning data without validation (with null→undefined transform)",
        )
        console.warn(`[SchemaFix] Error details: ${error?.message}`)
        return cleanNullsToUndefined(data)
      }

      // Re-throw other errors
      throw error
    }
  }

  z.ZodType.prototype.parseAsync = async function (data: any, params?: any) {
    try {
      // Try original validation first
      return await originalZodParseAsync.call(this, data, params)
    } catch (error: any) {
      // Log ALL errors to debug what's actually happening
      console.error("[SchemaFix] 🚨 Caught error during parseAsync:", {
        message: error?.message,
        name: error?.name,
      })

      // Check for _parse compatibility errors ONLY (not general validation errors)
      const is_ParseError =
        error?.message?.includes("_parse") ||
        error?.message?.includes("Cannot read property") ||
        error instanceof TypeError

      if (is_ParseError) {
        console.warn(
          "[SchemaFix] ⚠️  Detected _parse compatibility error in async, returning data without validation (with null→undefined transform)",
        )
        console.warn(`[SchemaFix] Error details: ${error?.message}`)
        return cleanNullsToUndefined(data)
      }

      // Re-throw other errors
      throw error
    }
  }

  // Also patch specific known schemas directly for extra safety
  schemasToBypass.forEach(({ name, schema }) => {
    const originalParse = schema.parse.bind(schema)
    const originalParseAsync = schema.parseAsync.bind(schema)

    ;(schema as any).parse = function (data: any) {
      try {
        // First try the REAL parse to get proper transformations
        // console.log(`[SchemaFix] 🔄 Attempting ${name}.parse with fallback`)
        const result = originalParse(data)
        console.log(`[SchemaFix] ✅ ${name}.parse succeeded`)
        return result
      } catch (error: any) {
        // If it fails with _parse compatibility error, fall back to cleaned data
        const is_ParseError =
          error?.message?.includes("_parse") || error?.message?.includes("Cannot read property")

        if (is_ParseError) {
          console.warn(
            `[SchemaFix] ⚠️  ${name}.parse failed with _parse compatibility error, using cleaned data fallback`,
          )
          // console.warn(`[SchemaFix] Error: ${error?.message}`)
          // console.log(`[SchemaFix] 📊 Input data keys:`, Object.keys(data || {}))
          const cleaned = cleanNullsToUndefined(data)
          // console.log(`[SchemaFix] 📊 Cleaned data keys:`, Object.keys(cleaned || {}))
          return cleaned
        }
        // Re-throw other errors (including real validation errors)
        throw error
      }
    }
    ;(schema as any).parseAsync = async function (data: any) {
      try {
        // First try the REAL parse to get proper transformations
        // console.log(`[SchemaFix] 🔄 Attempting ${name}.parseAsync with fallback`)
        const result = await originalParseAsync(data)
        console.log(`[SchemaFix] ✅ ${name}.parseAsync succeeded`)
        return result
      } catch (error: any) {
        // If it fails with _parse compatibility error, fall back to cleaned data
        const is_ParseError =
          error?.message?.includes("_parse") || error?.message?.includes("Cannot read property")

        if (is_ParseError) {
          // console.warn(
          //   `[SchemaFix] ⚠️  ${name}.parseAsync failed with _parse compatibility error, using cleaned data fallback`,
          // )
          // console.warn(`[SchemaFix] Error: ${error?.message}`)
          // console.log(`[SchemaFix] 📊 Input data keys:`, Object.keys(data || {}))
          return cleanNullsToUndefined(data)
        }
        // Re-throw other errors (including real validation errors)
        throw error
      }
    }
  })

  isPatched = true
  globalThis.__SCHEMA_FIX_APPLIED__ = true

  console.log("[SchemaFix] ✅ PATCH APPLIED SUCCESSFULLY")
  console.log("[SchemaFix] - Patched Zod.ZodType.prototype globally")
  console.log(`[SchemaFix] - Bypassed ${schemasToBypass.length} specific schemas`)
  console.log(
    "[SchemaFix] Global flag set: __SCHEMA_FIX_APPLIED__ =",
    globalThis.__SCHEMA_FIX_APPLIED__,
  )
  console.log("================================================================================")
}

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

// ============================================================================
// AUTO-APPLY ON IMPORT (this runs synchronously when the module is imported)
// ============================================================================
console.log("[SchemaFix] 📦 Module loaded, applying patch immediately...")
applySchemaFix()
console.log("[SchemaFix] 📦 Module initialization complete")
