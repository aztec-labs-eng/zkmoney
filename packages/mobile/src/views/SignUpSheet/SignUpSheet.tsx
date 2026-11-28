import { Linking, StyleSheet, View } from "react-native"
import {
  Announced,
  Button,
  CoinIcon,
  Disc,
  LinkRow,
  Sheet,
  SheetHead,
  size,
  space,
  Text,
} from "@obsidion/mobile-ds"
import { debugText } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import { PRIVACY_URL, TERMS_URL } from "../../logic/legal/legal"
import type { Reports } from "../../logic/report/report"
import { troubleOf, type SignUp } from "../../logic/signUp/signUp"
import { Debug, FailureMessage } from "../FailureMessage/FailureMessage"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy as wayIn } from "../WayInSheet/WayInSheet.copy"
import { copy } from "./SignUpSheet.copy"

interface Props {
  signUp: SignUp
  reports: Reports
  /** False when this build cannot ask for a passkey. */
  canAsk: boolean
  /** The token a guest picked in Add money, whose deposit address follows the sign-up. */
  symbol?: string
  /** Creates the account, or goes on from where the last try stopped. */
  onContinue(): void
  /** Back to Add money's tokens. Absent while a try runs, or outside Add money. */
  onBack?(): void
  /** Takes the sheet down. Absent while a try runs. */
  onClose?(): void
}

/**
 * Paper's O2 over Wallet: create the account first, with a passkey the phone saves. Inside Add
 * money, the sheet names the token whose address comes next.
 */
export function SignUpSheet({
  signUp,
  reports,
  canAsk,
  symbol,
  onContinue,
  onBack,
  onClose,
}: Props) {
  const trouble = troubleOf(signUp)
  const failed = trouble?.kind === "failed" || trouble?.kind === "saved" ? trouble : undefined
  const words = failed && (failed.kind === "saved" ? copy.saved : copy.failed)
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        mark={
          symbol ? (
            <CoinIcon symbol={symbol} chain="ethereum" size={size.sheetAvatar} />
          ) : (
            <Disc icon="person" tone="control" size={size.sheetAvatar} />
          )
        }
        title={symbol ? fill(copy.addToken, { symbol }) : copy.title}
        subtitle={symbol ? fill(copy.tokenLine, { symbol }) : copy.line}
        onBack={onBack}
        onClose={onClose}
      />
      <View style={styles.actions}>
        <Button
          title={signUp.busy ? copy.creating : trouble ? copy.tryAgain : copy.continue}
          busy={signUp.busy}
          isDisabled={!canAsk}
          onPress={onContinue}
        />
        {trouble?.kind === "closed" && (
          <Text variant="caption" tone="secondary" align="center">
            {wayIn.closed}
          </Text>
        )}
        {trouble?.kind === "refused" && (
          <FailureMessage failure={trouble.failure} reports={reports} style={styles.centered} />
        )}
        {failed && words && (
          <View style={styles.centered}>
            <Announced tone="bad" align="center">
              {words}
            </Announced>
            <Debug text={debugText(failed.failure)} />
            <ReportAction failure={failed.failure} title={words} reports={reports} />
          </View>
        )}
        {!canAsk && (
          <Text variant="fine" tone="secondary" align="center">
            {wayIn.unavailable}
          </Text>
        )}
      </View>
      <LinkRow
        links={[
          { label: wayIn.terms, onPress: () => void Linking.openURL(TERMS_URL) },
          { label: wayIn.privacy, onPress: () => void Linking.openURL(PRIVACY_URL) },
        ]}
      />
    </Sheet>
  )
}

const styles = StyleSheet.create({
  actions: { gap: space[12] },
  centered: { alignItems: "center", gap: space[4] },
})
