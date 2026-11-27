import { useEffect, useRef, useState } from "react"
import { Image, Linking, StyleSheet, View } from "react-native"
import {
  Button,
  Disc,
  GradientSpinner,
  GroupLabel,
  ListRow,
  Sheet,
  SheetHead,
  Text,
  TextButton,
  radius,
  space,
} from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import { useConnectedWallet } from "../../logic/l1Wallet/useWalletRequests"
import { cancelConnect, connect, disconnect } from "../../logic/l1Wallet/walletConnect"
import { pairingLink, WALLETS, walletGroups, type Wallet } from "../../logic/l1Wallet/wallets"
import { copy, LEARN_MORE_URL } from "./WalletPickerSheet.copy"

const LOGO = 28

/** Connect a wallet (B1): the wallets on this phone, then the popular ones, paired over WalletConnect. */
export function WalletPickerSheet({
  onConnected,
  onBack,
  onClose,
}: {
  onConnected(): void
  onBack(): void
  onClose(): void
}) {
  const wallet = useConnectedWallet()
  const [installed, setInstalled] = useState<ReadonlySet<string>>(new Set())
  const [pairing, setPairing] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    void Promise.all(
      WALLETS.map(async (w) => ((await Linking.canOpenURL(w.scheme)) ? w.scheme : undefined)),
    ).then((found) => setInstalled(new Set(found.filter((s) => s !== undefined))))
  }, [])
  // Only the wallet tapped last speaks: one the user left may still settle after it.
  const attempt = useRef(0)
  const pair = async (name: string, link: (uri: string) => string) => {
    const mine = ++attempt.current
    setFailed(false)
    setPairing(name)
    try {
      await connect(link)
      if (mine === attempt.current) onConnected()
    } catch {
      if (mine === attempt.current) setFailed(true)
    } finally {
      if (mine === attempt.current) setPairing(undefined)
    }
  }
  const pick = (wallet: Wallet) =>
    installed.has(wallet.scheme)
      ? void pair(wallet.name, (uri) => pairingLink(wallet, uri))
      : void Linking.openURL(wallet.store)
  const leave = (then: () => void) => () => {
    void cancelConnect()
    then()
  }
  const close = leave(onClose)
  const groups = walletGroups(installed)
  const row = (wallet: Wallet) => (
    <ListRow
      key={wallet.name}
      leading={
        pairing === wallet.name ? (
          <GradientSpinner size={LOGO} />
        ) : (
          <Image source={{ uri: wallet.logo }} style={styles.logo} />
        )
      }
      title={wallet.name}
      onPress={() => pick(wallet)}
    />
  )
  return (
    <Sheet onClose={close}>
      <SheetHead title={copy.title} onBack={leave(onBack)} onClose={close} />
      {pairing && (
        <Text tone="secondary" align="center">
          {fill(copy.opening, { wallet: pairing })}
        </Text>
      )}
      {failed && (
        <Text tone="secondary" align="center">
          {copy.failed}
        </Text>
      )}
      {groups.installed.length > 0 && (
        <View style={styles.group}>
          <GroupLabel>{copy.installed}</GroupLabel>
          {groups.installed.map(row)}
        </View>
      )}
      <View style={styles.group}>
        <GroupLabel>{copy.popular}</GroupLabel>
        {groups.popular.map(row)}
        <ListRow
          leading={
            pairing === copy.other ? (
              <GradientSpinner size={LOGO} />
            ) : (
              <Disc icon="wallet" size={LOGO} />
            )
          }
          title={copy.other}
          onPress={() => void pair(copy.other, (uri) => uri)}
        />
      </View>
      <View style={styles.foot}>
        <Text tone="secondary">{copy.newToWallets}</Text>
        <TextButton label={copy.learnMore} onPress={() => void Linking.openURL(LEARN_MORE_URL)} />
      </View>
      {wallet && (
        <Button
          buttonStyle="secondary"
          title={fill(copy.disconnect, { wallet: wallet.name })}
          onPress={() => void disconnect()}
        />
      )}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  group: { gap: space[4] },
  logo: { width: LOGO, height: LOGO, borderRadius: radius[8] },
  foot: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
})
