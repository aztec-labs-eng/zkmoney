import type {
  WithdrawCoin,
  WithdrawNetwork,
  WithdrawNetworkCoin,
} from "@obsidion/mobile-engine/protocol"
import { useEffect, useState, type ReactNode } from "react"
import { Pressable, View } from "react-native"
import {
  ChainIcon,
  CoinIcon,
  Icon,
  ListRow,
  radius,
  space,
  Text,
  themedStyles,
  usePalette,
} from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { networkName } from "../WithdrawScreen/WithdrawScreen"
import { copy } from "./WithdrawRoute.copy"

/**
 * Where a withdrawal lands, as two cards on one line: the network, and the coin it arrives as. Each
 * card's drop-down lists the others under the line.
 */
export function WithdrawRoute({
  networks,
  network,
  onNetwork,
  coins,
  coinsKnown,
  coin,
  onCoin,
}: {
  /** The chains beside Ethereum; empty leaves Ethereum alone, and undefined is still loading. */
  networks?: readonly WithdrawNetwork[]
  /** Undefined is Ethereum. */
  network?: WithdrawNetwork
  onNetwork(network?: WithdrawNetwork): void
  /** The coins the network lands, by the names it gives them. */
  coins: readonly WithdrawNetworkCoin[]
  /** False while the coins are a guess the page has yet to answer. */
  coinsKnown: boolean
  coin: WithdrawCoin
  onCoin(coin: WithdrawCoin): void
}) {
  const styles = useStyles()
  const { color } = usePalette()
  const [open, setOpen] = useState<"network" | "coin">()
  const chain = networkName(network)
  const otherNetworks = [undefined, ...(networks ?? [])].filter(
    (n) => n?.chainId !== network?.chainId,
  )
  const otherCoins = coins.filter((c) => c.symbol !== coin)
  const label = coins.find((c) => c.symbol === coin)?.label ?? coin
  const close = () => setOpen(undefined)
  const toggle = (which: "network" | "coin") => setOpen((o) => (o === which ? undefined : which))
  return (
    <View style={styles.group}>
      <View style={styles.line}>
        <Card
          title={copy.network}
          name={chain}
          icon={<ChainIcon chain={chain} size={32} />}
          change={copy.changeNetwork}
          loading={!networks}
          open={open === "network"}
          onPress={otherNetworks.length > 0 ? () => toggle("network") : undefined}
        />
        <Card
          title={copy.token}
          name={label}
          icon={<CoinIcon symbol={coin} chain={chain} size={32} />}
          change={copy.changeToken}
          loading={!coinsKnown}
          open={open === "coin"}
          onPress={otherCoins.length > 0 ? () => toggle("coin") : undefined}
        />
      </View>
      {open && (
        <View style={[styles.list, { backgroundColor: color.tile }]}>
          {open === "network"
            ? otherNetworks.map((n) => (
                <ListRow
                  key={n?.chainId ?? "ethereum"}
                  size="large"
                  leading={<ChainIcon chain={networkName(n)} size={32} />}
                  title={networkName(n)}
                  onPress={() => {
                    onNetwork(n)
                    close()
                  }}
                />
              ))
            : otherCoins.map((c) => (
                <ListRow
                  key={c.symbol}
                  size="large"
                  leading={<CoinIcon symbol={c.symbol} chain={chain} size={32} />}
                  title={c.label}
                  onPress={() => {
                    onCoin(c.symbol)
                    close()
                  }}
                />
              ))}
        </View>
      )}
    </View>
  )
}

/**
 * A half of the line: what it picks, the pick, and a drop-down while there is another to pick. The
 * drop-down shows while the choices load, so it does not pop in; it opens once they come.
 */
function Card({
  title,
  name,
  icon,
  change,
  loading,
  open,
  onPress,
}: {
  title: string
  name: string
  icon: ReactNode
  change: string
  loading: boolean
  open: boolean
  onPress?(): void
}) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <Pressable
      style={[styles.card, { backgroundColor: color.tile }]}
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityState={onPress ? { expanded: open } : undefined}
      accessibilityLabel={`${title}, ${name}`}
      accessibilityHint={onPress ? change : undefined}
    >
      <View style={styles.top}>
        {icon}
        {(onPress || loading) && (
          <View style={[styles.dropDown, { backgroundColor: color.control }]}>
            <Icon name={open ? "chevron-up" : "chevron-down"} size={14} color={color.textPrimary} />
          </View>
        )}
      </View>
      <Text variant="fine" tone="secondary">
        {title}
      </Text>
      <Text variant="label" numberOfLines={1}>
        {name}
      </Text>
    </Pressable>
  )
}

/** The last list each page gave, so a sheet opened after Withdraw has it on its first frame. */
const read = new WeakMap<EngineClient, readonly WithdrawNetwork[]>()

/**
 * The chains beside Ethereum the account's withdrawals land on: undefined until the page answers,
 * and empty after a failed read, which leaves Ethereum alone.
 */
export function useWithdrawNetworks(engine: EngineClient) {
  const [networks, setNetworks] = useState(() => read.get(engine))
  useEffect(() => {
    let current = true
    void engine.request("withdrawNetworks", null).then((r) => {
      const next = r.ok ? r.value : read.get(engine) ?? []
      read.set(engine, next)
      if (current) setNetworks(next)
    })
    return () => {
      current = false
    }
  }, [engine])
  return networks
}

const useStyles = themedStyles(() => ({
  group: { gap: space[8] },
  line: { flexDirection: "row" as const, gap: space[8] },
  card: { flex: 1, gap: space[4], padding: space[12], borderRadius: radius[16] },
  top: {
    flexDirection: "row" as const,
    justifyContent: "space-between" as const,
    alignItems: "flex-start" as const,
  },
  dropDown: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center" as const,
    justifyContent: "center" as const,
  },
  list: { borderRadius: radius[16], paddingHorizontal: space[8] },
}))
