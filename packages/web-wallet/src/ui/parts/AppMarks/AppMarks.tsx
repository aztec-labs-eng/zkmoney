import hyperliquid from "../../../assets/chains/hyperevm.svg"
import etherfi from "../../../assets/apps/etherfi.webp"
import athenaPay from "../../../assets/apps/athena-pay.webp"
import coinbase from "../../../assets/apps/coinbase.webp"
import kraken from "../../../assets/apps/kraken.webp"
import { IconStack } from "../IconStack/IconStack"
import styles from "./AppMarks.module.css"

const MARKS = [hyperliquid, etherfi, athenaPay, coinbase, kraken]

export function AppMarks() {
  return (
    <IconStack front>
      {MARKS.map((src) => (
        <img key={src} className={styles.mark} src={src} alt="" width={26} height={26} />
      ))}
    </IconStack>
  )
}
