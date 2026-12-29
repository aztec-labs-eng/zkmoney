import {
  CrossFade,
  GlyphShimmer,
  Shimmer,
  skeleton,
  SkeletonBlock,
  Text,
} from "@obsidion/mobile-ds"
import { copy } from "../BalanceHead/BalanceHead.copy"

/**
 * What an account's or an asset's row holds: a skeleton that fades into `text` once it is read,
 * dots while the eye hides it, and a shimmer while it can still climb.
 */
export function RowFigure({
  text,
  hidden,
  incomplete,
}: {
  text: string | undefined
  hidden: boolean
  incomplete: boolean
}) {
  if (hidden)
    return (
      <GlyphShimmer active={incomplete}>
        <Text variant="label">{copy.hidden}</Text>
      </GlyphShimmer>
    )
  return (
    <CrossFade
      ready={!!text}
      placeholder={
        <Shimmer style={skeleton.amount}>
          <SkeletonBlock {...skeleton.amount} />
        </Shimmer>
      }
    >
      <GlyphShimmer active={incomplete}>
        <Text variant="label">{text}</Text>
      </GlyphShimmer>
    </CrossFade>
  )
}
