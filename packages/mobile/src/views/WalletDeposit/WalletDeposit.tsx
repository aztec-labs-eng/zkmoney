import type { DepositOffer, DepositToken, EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import { StyleSheet, View } from "react-native"
import {
  AmountField,
  Button,
  Card,
  Chip,
  CoinIcon,
  DetailRows,
  size,
  space,
  Text,
} from "@obsidion/mobile-ds"
import { dollars, signed } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import type { Connected } from "../../logic/l1Wallet/walletConnect"
import { shortWallet } from "../../logic/l1Wallet/wallets"
import { amountText } from "../../logic/pay/pay"
import {
  atomic,
  checkSend,
  maxSend,
  sentAmount,
  youGet,
} from "../../logic/walletDeposit/walletDeposit"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./WalletDeposit.copy"

export type FundingStep = "amount" | "review" | "confirming"

interface Props {
  engine: EngineClient
  token: DepositToken
  offer: DepositOffer & { send: NonNullable<DepositOffer["send"]> }
  wallet: Connected
  /** The account's name, where the deposit lands. */
  to?: string
  /** DepositScreen holds it, so its Back returns from the review to the amount. */
  step: FundingStep
  onStep(step: FundingStep): void
  /**
   * DepositScreen holds these too: the form leaves once the send has a hash, and comes back with
   * them if the send reverts.
   */
  amount: string
  onAmount(amount: string): void
  failure?: EngineFailure
  onFailure(failure?: EngineFailure): void
  onChangeWallet(): void
}

/** Add money from the connected wallet: the amount (B2), its review (B3), then the wallet (B4). */
export function WalletDeposit({
  engine,
  token,
  offer,
  wallet,
  to,
  step,
  onStep: setStep,
  amount,
  onAmount: setAmount,
  failure,
  onFailure: setFailure,
  onChangeWallet,
}: Props) {
  const [balance, setBalance] = useState<string>()
  const { decimals, symbol } = token

  useEffect(() => {
    let current = true
    void engine
      .request("walletBalance", { token: token.address, account: wallet.address })
      .then((reply) => {
        if (!current) return
        if (reply.ok) setBalance(reply.value.amount)
        else setFailure(reply.failure)
      })
    return () => {
      current = false
    }
  }, [engine, token.address, wallet.address, setFailure])

  const check = checkSend(amount, offer.send, decimals, balance)
  const get = youGet(amount, offer.send.fee, decimals)
  const figure = (text: string) => dollars(String(atomic(text, decimals)), decimals)
  const words = { amount: sentAmount(amount), symbol, wallet: wallet.name }
  const from = `${wallet.name} · ${shortWallet(wallet.address)}`

  const confirm = async () => {
    setFailure(undefined)
    setStep("confirming")
    const reply = await engine.request("fundDeposit", {
      address: offer.address,
      token: token.address,
      amount: sentAmount(amount),
      fee: offer.send.fee,
      from: wallet.address,
      walletName: wallet.name,
    })
    if (reply.ok && "shortfall" in reply.value) {
      setBalance(reply.value.shortfall)
      setStep("amount")
      return
    }
    if (reply.ok) return
    setFailure(reply.failure)
    setStep("review")
  }

  if (step === "amount") {
    const error =
      check === "number" || check === "places" || check === "over"
        ? copy.check[check]
        : check === "below"
        ? fill(copy.check.below, { amount: figure(offer.send.min) })
        : check === "overLimit" && offer.send.max
        ? fill(copy.check.overLimit, { amount: figure(offer.send.max) })
        : undefined
    return (
      <>
        <View style={styles.hero}>
          <Text variant="heading" align="center">
            {fill(copy.amount.title, { symbol })}
          </Text>
          <Chip label={from} active={false} onPress={onChangeWallet} />
        </View>
        <AmountField
          label={copy.amount.youSend}
          value={amount}
          onChangeText={(text) => setAmount(amountText(text))}
          autoFocus
          note={
            balance === undefined
              ? undefined
              : fill(copy.amount.balance, { amount: figure(balance) })
          }
          action={
            balance === undefined
              ? undefined
              : {
                  label: copy.amount.max,
                  onPress: () => setAmount(maxSend(offer.send, decimals, balance)),
                }
          }
          error={error}
        />
        <Card padding={space[16]} style={styles.gap}>
          <Text variant="label">
            {fill(copy.amount.youGet, { amount: get ? figure(get) : "—" })}
          </Text>
          <Text variant="caption" tone="secondary">
            {fill(copy.amount.feeLine, { fee: offer.fee, minutes: String(offer.minutes) })}
          </Text>
        </Card>
        {failure && <FailureMessage failure={failure} reports={engine.reports} />}
        <Button
          title={copy.amount.review}
          isDisabled={check !== "ok"}
          onPress={() => setStep("review")}
        />
      </>
    )
  }

  const confirming = step === "confirming"
  const title = confirming ? copy.confirming.title : copy.review.title
  return (
    <>
      <View style={styles.hero}>
        <CoinIcon symbol={symbol} chain="ethereum" size={size.sheetAvatar} />
        <Text variant="heading" align="center">
          {fill(title, words)}
        </Text>
        <Text tone="secondary" align="center">
          {confirming ? fill(copy.confirming.lead, words) : copy.review.lead}
        </Text>
      </View>
      <Card padding={space[24]} style={styles.gap}>
        <DetailRows
          rows={[
            [copy.review.from, from],
            ...(to ? [[copy.review.to, to] as const] : []),
            "divider",
            [copy.review.youSend, `${sentAmount(amount)} ${symbol}`],
            [copy.review.fee, signed(offer.fee, "out")],
            [copy.review.arrivesIn, fill(copy.review.minutes, { minutes: String(offer.minutes) })],
            [copy.review.youGet, get ? `≈ ${signed(figure(get), "in")}` : "—"],
          ]}
        />
        {failure && <FailureMessage failure={failure} reports={engine.reports} />}
        <Button
          title={confirming ? copy.confirming.waiting : copy.review.confirm}
          busy={confirming}
          isDisabled={confirming}
          onPress={() => void confirm()}
        />
      </Card>
    </>
  )
}

const styles = StyleSheet.create({
  hero: { alignItems: "center", gap: space[8] },
  gap: { gap: space[8] },
})
