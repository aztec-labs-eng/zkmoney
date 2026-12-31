import { Children, Fragment, type ReactNode } from "react"
import { Card } from "./Card"
import { Divider } from "./Divider"

/** Rows in one card, such as a day's `ActivityRow`s, with a hairline between each two. */
export function RowGroup({ children }: { children: ReactNode }) {
  return (
    <Card>
      {Children.toArray(children).map((row, i) => (
        <Fragment key={i}>
          {i > 0 && <Divider />}
          {row}
        </Fragment>
      ))}
    </Card>
  )
}
