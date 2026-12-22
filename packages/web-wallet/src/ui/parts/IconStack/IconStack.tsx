import { Children, type ReactNode } from "react"
import styles from "./IconStack.module.css"

export function IconStack({
  children,
  front = false,
  small = false,
}: {
  children: ReactNode
  front?: boolean
  small?: boolean
}) {
  const cls = [styles.stack, front && styles.front, small && styles.small]
  return (
    <span className={cls.filter(Boolean).join(" ")}>
      {front ? Children.toArray(children).reverse() : children}
    </span>
  )
}
