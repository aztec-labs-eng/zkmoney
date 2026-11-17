import type { DepositAction, EngineAccount, EngineFailure } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useState } from "react"
import { ActivityIndicator, StyleSheet } from "react-native"
import {
  Button,
  Card,
  color,
  DetailRows,
  QrCard,
  ScreenHeader,
  space,
  StatusBadge,
  Text,
  TextButton,
  TextTabs,
} from "@obsidion/mobile-ds"
import {
  capacityNote,
  closedNote,
  depositStatus,
  limitRows,
  swapNote,
} from "../../logic/deposit/deposit"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./DepositScreen.copy"

interface Props {
  engine: EngineClient
  account: EngineAccount
  onBack(): void
}

/**
 * A stopgap deposit page until the redesign: the account's deposit address on Ethereum and its code,
 * what one deposit may carry, and what reached the address. It connects no wallet: the person sends
 * from their own wallet or exchange.
 */
export function DepositScreen({ engine, account, onBack }: Props) {
  const deposit = account.deposit
  const verdict = account.actions?.deposit
  const open = verdict === "open"
  const [picked, setPicked] = useState<string>()
  const [copiedFor, setCopiedFor] = useState<string>()
  const [checking, setChecking] = useState(false)
  /** The bridge's own failure: the page could not take the action at all. */
  const [unsent, setUnsent] = useState<EngineFailure>()
  const coins = deposit?.coins
  const coin = coins?.find(({ token }) => token === picked) ?? coins?.[0]
  const token = coin?.token
  const address = deposit?.address
  const limits = deposit?.limits?.token === token ? deposit?.limits : undefined

  const act = async (action: DepositAction) => {
    const reply = await engine.request("depositAction", action)
    setUnsent(reply.ok ? undefined : reply.failure)
  }

  // Hands out an address from the pool, or gives back the one a relaunch kept, and reads its
  // balance while the page is open. Leaving lets it go, so each visit shows a fresh address, as on
  // the web. The page still watches every address it handed out.
  useEffect(() => {
    if (!open) return
    const ask = (action: DepositAction) => engine.request("depositAction", action)
    void ask({ action: "address" }).then((reply) => setUnsent(reply.ok ? undefined : reply.failure))
    void ask({ action: "watch", on: true })
    return () => {
      void ask({ action: "watch", on: false })
      void ask({ action: "dropAddress" })
    }
  }, [engine, open])

  useEffect(() => {
    if (open && token) void engine.request("depositAction", { action: "limits", token })
  }, [engine, open, token])

  const onCopy = async () => {
    if (!address) return
    await Clipboard.setStringAsync(address.address)
    setCopiedFor(address.address)
  }
  const onCheck = async () => {
    setChecking(true)
    await act({ action: "check" })
    setChecking(false)
  }
  const onNew = async () => {
    await act({ action: "dropAddress" })
    await act({ action: "address" })
  }

  const note = closedNote(verdict)
  const status = address && depositStatus(address, deposit?.watch)
  const copied = !!address && copiedFor === address.address
  const swap = coin && coins && swapNote(coin, coins)
  const capacity = capacityNote(limits)
  const failure = unsent ?? deposit?.failure

  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {!open ? (
        note ? (
          <Text tone="secondary">{note}</Text>
        ) : (
          <ActivityIndicator color={color.textSecondary} />
        )
      ) : (
        <>
          {coins && coins.length > 1 && coin && (
            <TextTabs
              items={coins.map(({ token: key, symbol }) => ({ key, label: symbol }))}
              value={coin.token}
              onChange={setPicked}
            />
          )}
          <QrCard
            value={address?.address}
            label={copy.code}
            title={coin ? fill(copy.send, { symbol: coin.symbol }) : copy.sendAny}
            lead={address ? copy.lead : deposit?.capped ? copy.capped : copy.creating}
          />
          {address && (
            <Card tone="surface" padding={space[16]} style={styles.card}>
              <Text variant="label" tone="secondary">
                {fill(copy.addressFor, { name: address.name })}
              </Text>
              <Text variant="bodyMed" selectable>
                {address.address}
              </Text>
            </Card>
          )}
          {address ? (
            <Button
              icon={copied ? "check" : "copy"}
              title={copied ? copy.copied : copy.copy}
              onPress={() => void onCopy()}
            />
          ) : (
            (deposit?.capped || failure) &&
            !deposit?.handingOut && (
              <Button
                buttonStyle="secondary"
                title={copy.retry}
                onPress={() => void act({ action: "address" })}
              />
            )
          )}
          {status && (
            <Card tone="surface" padding={space[16]} style={styles.card}>
              <StatusBadge label={status.badge.label} tone={status.badge.tone} />
              <Text variant="bodyBold">{status.title}</Text>
              <Text tone="secondary">{status.line}</Text>
              {status.watch && (
                <Text variant="caption" tone="secondary">
                  {status.watch}
                </Text>
              )}
              {status.note && (
                <Text variant="caption" tone="warn">
                  {status.note}
                </Text>
              )}
              {address.phase === "ready" && (
                <TextButton
                  label={checking ? copy.checking : copy.check}
                  onPress={() => void onCheck()}
                />
              )}
            </Card>
          )}
          {address?.phase === "arrived" && (
            <Button buttonStyle="secondary" title={copy.again} onPress={() => void onNew()} />
          )}
          {swap && (
            <Text variant="caption" tone="secondary">
              {swap}
            </Text>
          )}
          {capacity && (
            <Text variant="caption" tone="warn" accessibilityRole="alert">
              {capacity}
            </Text>
          )}
          {limits && coin && (
            <>
              <Text variant="label" tone="secondary">
                {copy.limits}
              </Text>
              <DetailRows rows={limitRows(limits, coin)} />
            </>
          )}
          <Card tone="surface" padding={space[16]} style={styles.card}>
            <Text variant="bodyBold">{copy.info.lossTitle}</Text>
            <Text variant="caption" tone="secondary">
              {copy.info.lossBody}
            </Text>
            <Text variant="bodyBold">{copy.info.onceTitle}</Text>
            <Text variant="caption" tone="secondary">
              {copy.info.onceBody}
            </Text>
          </Card>
          {failure && <FailureMessage failure={failure} />}
        </>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  card: { gap: space[8] },
})
