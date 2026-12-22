import type { z } from "zod"
import type { OxideFeature } from "@obsidion/core/types"
import type { ProfileNetwork } from "../schema.js"

export interface OxideRole {
  project: string
  contracts?: readonly string[]
  bridges?: readonly string[]
  optional?: boolean
}

export type OxideRoles = Readonly<Record<string, OxideRole>>

export interface FeatureContext {
  network: ProfileNetwork
  l1ChainId: number
}

export interface FeatureIssue {
  message: string
  path: (string | number)[]
}

export type FeaturePath = (string | number)[]

export interface ContractRef {
  path: FeaturePath
  address: string
}

export interface FeatureChainRefs {
  l1Contracts: ContractRef[]
  chains: {
    path: FeaturePath
    chainId: number
    rpcUrl: string
    contracts: ContractRef[]
    tokens: (ContractRef & { symbol: string })[]
  }[]
}

export interface FeatureDefinition<
  Id extends string = string,
  Schema extends z.ZodType = z.ZodType,
  Roles extends OxideRoles = OxideRoles,
> {
  id: Id
  schema: Schema
  oxide?: Roles
  check?: (payload: z.infer<Schema>, context: FeatureContext) => FeatureIssue[]
  onChain?: (payload: z.infer<Schema>) => FeatureChainRefs
}

export function defineFeature<
  const Id extends string,
  Schema extends z.ZodType,
  const Roles extends OxideRoles = Record<never, OxideRole>,
>(definition: FeatureDefinition<Id, Schema, Roles>): FeatureDefinition<Id, Schema, Roles> {
  return definition
}

export type AnyFeatureDefinition = FeatureDefinition<string, z.ZodType, any>
export type FeatureRegistry = readonly AnyFeatureDefinition[]

type RolesOf<D> = D extends FeatureDefinition<string, z.ZodType, infer R> ? R : never
type PayloadOf<D> = D extends FeatureDefinition<string, infer S, OxideRoles> ? z.infer<S> : never
type OptionalRoles<R> = { [K in keyof R]: R[K] extends { optional: true } ? K : never }[keyof R]
type RequiredRoles<R> = Exclude<keyof R, OptionalRoles<R>>

export type FeatureEntry<D> = PayloadOf<D> & {
  oxide: { [K in RequiredRoles<RolesOf<D>>]: string } & {
    [K in OptionalRoles<RolesOf<D>>]?: string
  }
}

export type ResolvedFeature<D> = PayloadOf<D> & {
  oxide: { [K in RequiredRoles<RolesOf<D>>]: OxideFeature } & {
    [K in OptionalRoles<RolesOf<D>>]?: OxideFeature
  }
}

export type FeaturesOf<R extends FeatureRegistry> = {
  [D in R[number] as D["id"]]?: FeatureEntry<D>
}

export type ResolvedFeaturesOf<R extends FeatureRegistry> = {
  [D in R[number] as D["id"]]?: ResolvedFeature<D>
}
