import { Text } from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import { copy } from "./SignUpSteps.copy"

/** Where a sign-up a paylink pays for stands among its three steps, as the web's stepper shows it. */
export function SignUpSteps({ step }: { step: 1 | 2 | 3 }) {
  return (
    <Text variant="caption" tone="secondary" align="center">
      {fill(copy.step, { n: String(step), label: copy.labels[step - 1] ?? "" })}
    </Text>
  )
}
