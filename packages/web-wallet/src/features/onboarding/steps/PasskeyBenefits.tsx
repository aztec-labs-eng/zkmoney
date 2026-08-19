import { Card, NumberedStepRow } from "@obsidion/web-ds"

/** The three passkey benefit lines on /enter (returning-user sign-in). */
export function PasskeyBenefits() {
  return (
    <Card radius={16} padding={16} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <NumberedStepRow icon="key">
        Use this passkey to enter zk.money. Nothing to remember, nothing to lose.
      </NumberedStepRow>
      <NumberedStepRow icon="lock">
        Passkeys can't be phished or stolen the way passwords can.
      </NumberedStepRow>
      <NumberedStepRow icon="lock-shield">
        Built for self-custody. Only you can access your account.
      </NumberedStepRow>
    </Card>
  )
}
