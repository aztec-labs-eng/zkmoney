import {
  type LaptopCreation,
  type PhoneReach,
  type SheetReopen,
  type SignUpChoice,
  type SignUpOptions,
  currentUserAgentInfoSync,
  ignoresHintsFor,
  keptPasskeyApiFor,
  passkeyExtensionFor,
  signUpOptionsFor,
} from "@obsidion/passkey-web"
import { localRefusalsOverLimit } from "./localRefusals"

export function signUpSheetOptions(input: {
  creation: LaptopCreation
  reach: PhoneReach
  preferred?: SignUpChoice
  reopened?: SheetReopen
  refusals: number
  phoneLink: boolean
}): SignUpOptions {
  const extension = passkeyExtensionFor()
  const ua = currentUserAgentInfoSync()
  const { refusals, ...probed } = input
  return signUpOptionsFor({
    ...probed,
    extension,
    protonKept: keptPasskeyApiFor("create") !== undefined,
    refusedOften: localRefusalsOverLimit(extension !== "none", refusals),
    ignoresHints: ignoresHintsFor(ua),
    os: ua.osFamily,
  })
}

export const PHONE_CREATION: LaptopCreation = { local: false, chromeTip: false }
