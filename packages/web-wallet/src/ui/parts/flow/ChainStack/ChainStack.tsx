import { fmt } from "../../../../lib/fmt"
import { ChainIcon } from "../../ChainIcon/ChainIcon"
import { IconStack } from "../../IconStack/IconStack"
import copy from "./ChainStack.copy"

export function ChainStack({
  chains,
  size,
  max = 5,
  label,
}: {
  chains: readonly { chainId: number; name: string }[]
  size: number
  max?: number
  label?: string
}) {
  const more = chains.length - max
  return (
    <>
      <IconStack front small={size < 20}>
        {chains.slice(0, max).map((chain) => (
          <ChainIcon key={chain.chainId} chainId={chain.chainId} name={chain.name} size={size} />
        ))}
      </IconStack>
      {more > 0 ? fmt(more === 1 ? copy.moreNetwork : copy.moreNetworks, { count: more }) : label}
    </>
  )
}
