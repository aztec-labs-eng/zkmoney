import coins1x from "../assets/coins-ring.webp"
import coins2x from "../assets/coins-ring@2x.webp"

/** The coin ring shared by the landing hero, the tag card and the share card; `sizes` is the rendered CSS width. */
export function CoinRing({ className, sizes }: { className: string; sizes: string }) {
  return (
    <img
      className={className}
      src={coins1x}
      srcSet={`${coins1x} 1024w, ${coins2x} 2046w`}
      sizes={sizes}
      alt=""
    />
  )
}
