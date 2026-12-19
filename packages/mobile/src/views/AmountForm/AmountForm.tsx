import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { AmountField, Button, Field, SheetHead, space, Text } from "@obsidion/mobile-ds"
import { amountProblem, amountText } from "../../logic/pay/pay"
import { copy } from "./AmountForm.copy"

interface Props {
  title: string
  subtitle?: string
  /** Over the title, such as the demo's pill. */
  mark?: ReactNode
  onClose(): void
  amount: string
  /** Takes the amount as typed, less what an amount is not written with. */
  onAmount(amount: string): void
  /** False holds the amount, as a request fixes what paying it sends. */
  editable?: boolean
  /** Under the amount: what there is to spend, and what VoiceOver says for it when the text doesn't read. */
  available?: { text: string; label?: string }
  /** A chip beside what there is to spend, such as Max. */
  action?: { label: string; onPress(): void }
  /** Why a well-typed amount can't go, such as one over the balance. A mistyped one says why itself. */
  limit?: string
  /**
   * The message that goes with the money, when the sheet carries one. With `label`, the label shows
   * over the field, and `placeholder` stands in for the form's own.
   */
  message?: { value: string; onChange(text: string): void; label?: string; placeholder?: string }
  /** What shows between the fields and the button, such as what went wrong. */
  children?: ReactNode
  submit: string
  /** Off until the form holds something that can go. */
  ready: boolean
  /** The form is being checked, such as while its fee is priced: the button spins while it stays off. */
  busy?: boolean
  onSubmit(): void
  /** Under the button. */
  footnote?: string
}

/**
 * A sheet's amount step: its head, the amount on its tile, the message, what went wrong, and the
 * button that goes on. Send's pay sheet and the request to a contact are both this step, so they
 * read and work alike. It goes inside the sheet's `Sheet`, which spaces what it returns.
 */
export function AmountForm({
  title,
  subtitle,
  mark,
  onClose,
  amount,
  onAmount,
  editable = true,
  available,
  action,
  limit,
  message,
  children,
  submit,
  ready,
  busy,
  onSubmit,
  footnote,
}: Props) {
  const problem = amountProblem(amount)
  return (
    <>
      <SheetHead title={title} subtitle={subtitle} mark={mark} onClose={onClose} />
      <AmountField
        label={copy.amount}
        value={amount}
        onChangeText={(text) => onAmount(amountText(text))}
        autoFocus={editable}
        editable={editable}
        note={available?.text}
        noteLabel={available?.label}
        action={action}
        error={problem ? copy.amountProblem[problem] : limit}
      />
      {message && (
        <Field
          pill={!message.label}
          label={message.label ?? copy.note}
          placeholder={message.placeholder ?? copy.notePlaceholder}
          value={message.value}
          onChangeText={message.onChange}
          autoCorrect
        />
      )}
      {children}
      <View style={styles.submit}>
        <Button title={submit} isDisabled={!ready} busy={busy} onPress={onSubmit} />
        {footnote && (
          <Text variant="fine" tone="secondary" align="center">
            {footnote}
          </Text>
        )}
      </View>
    </>
  )
}

const styles = StyleSheet.create({ submit: { gap: space[12] } })
