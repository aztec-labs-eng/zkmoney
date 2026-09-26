/**
 * The asks in `REGISTRATION_ASK_DEPOSIT_TOTAL` must clear the floors of the schedules the account
 * service signs, read from the secrets manifest's defaults, after the stablecoin swap's worst-case
 * loss. The portal cut and the swap's slippage bound come from the vendored oxide pin. deploy-lib
 * is outside this repository's supported Oxide build subset, so this test parses that source as a
 * parity input and pins the public export names and `profileFor` lookup shape explicitly.
 */

import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import ts from "typescript"
import { describe, expect, it } from "vitest"
import { REGISTRATION_SWEEP_FEE } from "@oxide/l1-contracts"
import { REGISTRATION_ASK_DEPOSIT_TOTAL, registrationFloor } from "@obsidion/core/constants"
import type { RegistrationKind, RegistrationSchedule } from "@obsidion/core/types"

const deploymentProfilesPath = resolve(
  __dirname,
  "../../../../vendor/oxide/yarn-project/deploy-lib/src/deployment_env_profile.ts",
)
const deploymentProfilesSource = readFileSync(deploymentProfilesPath, "utf8")

function hasExport(node: ts.Node & { modifiers?: ts.NodeArray<ts.ModifierLike> }): boolean {
  return node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false
}

function property(object: ts.ObjectLiteralExpression, name: string): ts.PropertyAssignment {
  const found = object.properties.find(
    (candidate): candidate is ts.PropertyAssignment =>
      ts.isPropertyAssignment(candidate) &&
      ((ts.isIdentifier(candidate.name) && candidate.name.text === name) ||
        (ts.isStringLiteral(candidate.name) && candidate.name.text === name)),
  )
  if (!found) throw new Error(`oxide deployment policy no longer declares ${name}`)
  return found
}

function oxideRegistrationPolicy(source: string) {
  const file = ts.createSourceFile(deploymentProfilesPath, source, ts.ScriptTarget.Latest, true)
  const exportedConst = (name: string) => {
    for (const statement of file.statements) {
      if (!ts.isVariableStatement(statement) || !hasExport(statement)) continue
      const declaration = statement.declarationList.declarations.find(
        (candidate) => ts.isIdentifier(candidate.name) && candidate.name.text === name,
      )
      if (declaration?.initializer) return declaration.initializer
    }
    throw new Error(`oxide deployment policy no longer exports ${name}`)
  }

  const profilesDeclaration = file.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => [...statement.declarationList.declarations])
    .find(
      (declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === "PROFILES",
    )
  if (
    !profilesDeclaration?.initializer ||
    !ts.isObjectLiteralExpression(profilesDeclaration.initializer)
  ) {
    throw new Error("oxide deployment policy no longer declares PROFILES as an object")
  }

  const fpcFundingCuts = Object.fromEntries(
    (["dev", "staging", "prod"] as const).map((environment) => {
      const profile = property(
        profilesDeclaration.initializer as ts.ObjectLiteralExpression,
        environment,
      )
      if (!ts.isObjectLiteralExpression(profile.initializer)) {
        throw new Error(`oxide deployment policy ${environment} profile is no longer an object`)
      }
      const cut = property(profile.initializer, "fpcFundingCut").initializer
      if (!ts.isStringLiteral(cut) || !/^\d+$/.test(cut.text)) {
        throw new Error(
          `oxide deployment policy ${environment} fpcFundingCut is no longer a decimal string`,
        )
      }
      return [environment, BigInt(cut.text)]
    }),
  ) as Record<"dev" | "staging" | "prod", bigint>

  const slippage = exportedConst("REGISTRATION_SWAP_MAX_SLIPPAGE_BPS").getText(file)
  if (!/^\d+n$/.test(slippage)) {
    throw new Error("oxide REGISTRATION_SWAP_MAX_SLIPPAGE_BPS is no longer a bigint literal")
  }

  const profileFor = file.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === "profileFor" &&
      hasExport(statement),
  )
  const returned = profileFor?.body?.statements.find(ts.isReturnStatement)?.expression
  if (
    !profileFor ||
    profileFor.parameters.length !== 1 ||
    !ts.isIdentifier(profileFor.parameters[0]!.name) ||
    profileFor.parameters[0]!.name.text !== "deploymentEnv" ||
    !returned ||
    !ts.isElementAccessExpression(returned) ||
    !ts.isIdentifier(returned.expression) ||
    returned.expression.text !== "PROFILES" ||
    !ts.isIdentifier(returned.argumentExpression) ||
    returned.argumentExpression.text !== "deploymentEnv"
  ) {
    throw new Error("oxide deployment policy no longer exports profileFor as the PROFILES lookup")
  }

  return { fpcFundingCuts, slippageBps: BigInt(slippage.slice(0, -1)) }
}

const oxidePolicy = oxideRegistrationPolicy(deploymentProfilesSource)

/** The schedule the account service signs when its secrets are left at the manifest defaults. */
function manifestSchedules(): Record<RegistrationKind, RegistrationSchedule> {
  const manifest = JSON.parse(
    readFileSync(resolve(__dirname, "../../../../iac/secrets/manifest.json"), "utf8"),
  ) as { entries: { path: string; default?: string }[] }
  const value = (name: string) => {
    const entry = manifest.entries.find((e) => e.path === `account-service/${name}`)
    if (entry?.default === undefined) throw new Error(`${name} has no manifest default`)
    return BigInt(entry.default)
  }
  return {
    standard: { min: value("ACCOUNT_REGISTRATION_MIN"), fee: value("ACCOUNT_REGISTRATION_FEE") },
    earned_tag: { min: value("ACCOUNT_REGISTRATION_EARNED_MIN"), fee: REGISTRATION_SWEEP_FEE },
  }
}

const afterWorstSwap = (ask: bigint) => (ask * (10_000n - oxidePolicy.slippageBps)) / 10_000n

describe("the registration ask against the schedule the manifest defaults", () => {
  const schedules = manifestSchedules()

  it("pins the public Oxide policy exports and profile lookup", () => {
    expect(() =>
      oxideRegistrationPolicy(
        deploymentProfilesSource.replace(
          "export const REGISTRATION_SWAP_MAX_SLIPPAGE_BPS",
          "export const RENAMED_SWAP_MAX_SLIPPAGE_BPS",
        ),
      ),
    ).toThrow("no longer exports REGISTRATION_SWAP_MAX_SLIPPAGE_BPS")
    expect(() =>
      oxideRegistrationPolicy(
        deploymentProfilesSource.replace(
          "export function profileFor",
          "export function renamedProfileFor",
        ),
      ),
    ).toThrow("no longer exports profileFor as the PROFILES lookup")
  })

  it("uses one portal cut across all Oxide deployment profiles", () => {
    expect(oxidePolicy.fpcFundingCuts).toEqual({
      dev: oxidePolicy.fpcFundingCuts.staging,
      staging: oxidePolicy.fpcFundingCuts.staging,
      prod: oxidePolicy.fpcFundingCuts.staging,
    })
  })

  it.each(["standard", "earned_tag"] as const)(
    "%s: the ask clears the signed floor after the swap's worst-case loss",
    (kind) => {
      expect(afterWorstSwap(REGISTRATION_ASK_DEPOSIT_TOTAL[kind])).toBeGreaterThanOrEqual(
        registrationFloor(schedules[kind], oxidePolicy.fpcFundingCuts.staging),
      )
    },
  )

  it("signs fees the relayer's sweep can be paid from", () => {
    expect(schedules.standard.fee).toBeGreaterThanOrEqual(REGISTRATION_SWEEP_FEE)
    expect(schedules.earned_tag.fee).toBeGreaterThanOrEqual(REGISTRATION_SWEEP_FEE)
  })
})
