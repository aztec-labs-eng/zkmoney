import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import { namehash, normalize } from "viem/ens"

import { BatchValidationError } from "./schema.js"

const TAG_SHAPE = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/
const DOMAIN_SHAPE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/

export function requireCanonicalBareName(value: string): string {
  if (
    value !== value.trim() ||
    value !== value.toLowerCase() ||
    value.length > MAX_TAG_LENGTH ||
    !TAG_SHAPE.test(value)
  ) {
    throw new BatchValidationError("batch contains a non-canonical bare name")
  }
  try {
    if (normalize(value) !== value) {
      throw new BatchValidationError("batch contains a non-canonical bare name")
    }
  } catch (error) {
    if (error instanceof BatchValidationError) throw error
    throw new BatchValidationError("batch contains a non-canonical bare name")
  }
  return value
}

export function requireCanonicalDomain(value: string): string {
  if (value !== value.trim() || value !== value.toLowerCase() || !DOMAIN_SHAPE.test(value)) {
    throw new Error("the configured ENS domain is not canonical")
  }
  return value
}

export function composeNameHash(name: string, domain: string): string {
  return namehash(`${requireCanonicalBareName(name)}.${requireCanonicalDomain(domain)}`).slice(2)
}
