import { useId } from "react"
import { Icon } from "./Icon"

export interface PrivatePaymentCardProps {
  /** "From", over the sender. */
  fromLabel: string
  /** "To", over the recipient; phone widths show it. */
  toLabel: string
  /** The line under them, such as "Private payment · Today". */
  caption: string
  /** Who can see the payment, such as "Only you and the recipient can see this". */
  note: string
  className?: string
}

/** Stand-ins for the sender, the recipient and the amount: blurred, they read as hidden data. */
const SENDER = "4aeb•6ba654"
const RECIPIENT = "a51b•0494ed"
const AMOUNT = "7c63•a04"

/**
 * A private payment as the people outside it see it: a lock, the sender, the recipient and the
 * amount blurred, and a line on who can see it.
 */
export function PrivatePaymentCard({
  fromLabel,
  toLabel,
  caption,
  note,
  className,
}: PrivatePaymentCardProps) {
  return (
    <div className={["zkm-private-payment", className].filter(Boolean).join(" ")}>
      <div className="zkm-private-payment__body">
        <LockArt />
        <div className="zkm-private-payment__who">
          <span className="zkm-private-payment__party">
            <b>{fromLabel}</b>
            <span className="zkm-private-payment__hidden" aria-hidden="true">
              {SENDER}
            </span>
          </span>
          <span className="zkm-private-payment__party zkm-private-payment__party--to">
            <b>{toLabel}</b>
            <span className="zkm-private-payment__hidden" aria-hidden="true">
              {RECIPIENT}
            </span>
          </span>
          <span className="zkm-private-payment__caption">{caption}</span>
        </div>
        <span className="zkm-private-payment__amount" aria-hidden="true">
          {AMOUNT}
        </span>
      </div>
      <div className="zkm-private-payment__note">
        <Icon name="eye-off" size={16} />
        {note}
      </div>
    </div>
  )
}

/** The silver padlock. */
function LockArt() {
  const id = useId().replace(/[^\w-]/g, "")
  const ref = (name: string) => `url(#${id}${name})`
  const shackle = "M118 262 V150 A82 82 0 0 1 282 150 V262"
  const keyhole = "M200 300 a26 26 0 0 1 13 48.5 L220 398 H180 L187 348.5 A26 26 0 0 1 200 300 Z"
  return (
    <svg
      className="zkm-private-payment__lock"
      viewBox="0 0 400 500"
      width="40"
      height="50"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id={`${id}shine`}
          x1="72"
          y1="40"
          x2="328"
          y2="260"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#E3E5EE" />
          <stop offset="0.25" stopColor="#7D8199" />
          <stop offset="0.45" stopColor="#F2F3F8" />
          <stop offset="0.7" stopColor="#5B5F75" />
          <stop offset="1" stopColor="#C9CCDA" />
        </linearGradient>
        <linearGradient
          id={`${id}body`}
          x1="0"
          y1="232"
          x2="0"
          y2="462"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#F7F8FB" />
          <stop offset="0.07" stopColor="#C9CCDA" />
          <stop offset="0.24" stopColor="#5B5F75" />
          <stop offset="0.4" stopColor="#2A2C35" />
          <stop offset="0.5" stopColor="#8D91A6" />
          <stop offset="0.54" stopColor="#E9EBF2" />
          <stop offset="0.72" stopColor="#7D8199" />
          <stop offset="0.9" stopColor="#2E3039" />
          <stop offset="1" stopColor="#5B5F75" />
        </linearGradient>
        <linearGradient
          id={`${id}edge`}
          x1="48"
          y1="0"
          x2="352"
          y2="0"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#0E0E10" stopOpacity="0.75" />
          <stop offset="0.12" stopColor="#0E0E10" stopOpacity="0" />
          <stop offset="0.3" stopColor="#FFFFFF" stopOpacity="0.16" />
          <stop offset="0.42" stopColor="#FFFFFF" stopOpacity="0" />
          <stop offset="0.78" stopColor="#0E0E10" stopOpacity="0" />
          <stop offset="1" stopColor="#0E0E10" stopOpacity="0.8" />
        </linearGradient>
        <linearGradient
          id={`${id}rim`}
          x1="0"
          y1="232"
          x2="0"
          y2="462"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.95" />
          <stop offset="0.18" stopColor="#FFFFFF" stopOpacity="0" />
          <stop offset="0.88" stopColor="#FFFFFF" stopOpacity="0" />
          <stop offset="1" stopColor="#C9CCDA" stopOpacity="0.5" />
        </linearGradient>
        <linearGradient
          id={`${id}hole`}
          x1="0"
          y1="298"
          x2="0"
          y2="400"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#050506" />
          <stop offset="0.75" stopColor="#2A2C35" />
          <stop offset="1" stopColor="#C9CCDA" />
        </linearGradient>
        <linearGradient id={`${id}glint`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0" />
          <stop offset="0.5" stopColor="#FFFFFF" stopOpacity="0.45" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
        <clipPath id={`${id}clip`}>
          <rect x="48" y="232" width="304" height="230" rx="54" />
        </clipPath>
      </defs>
      <path d={shackle} transform="translate(0 6)" fill="none" stroke="#1A1B20" strokeWidth="48" />
      <path d={shackle} fill="none" stroke="#2A2C35" strokeWidth="46" />
      <path d={shackle} fill="none" stroke={ref("shine")} strokeWidth="40" />
      <path
        d={shackle}
        transform="translate(5 3)"
        fill="none"
        stroke="#2E3039BF"
        strokeWidth="16"
      />
      <path
        d={shackle}
        transform="translate(-6 -3)"
        fill="none"
        stroke="#E9EBF2"
        strokeWidth="10"
      />
      <path d={shackle} transform="translate(-7 -4)" fill="none" stroke="#FFFFFF" strokeWidth="3" />
      <rect x="48" y="244" width="304" height="230" rx="54" fill="#141518" />
      <rect x="48" y="238" width="304" height="230" rx="54" fill="#3E4153" />
      <rect x="48" y="232" width="304" height="230" rx="54" fill={ref("body")} />
      <rect x="48" y="232" width="304" height="230" rx="54" fill={ref("edge")} />
      <g clipPath={ref("clip")}>
        <path d="M104 232 H146 L104 462 H62 Z" fill={ref("glint")} opacity="0.5" />
        <path d="M162 232 H170 L128 462 H120 Z" fill={ref("glint")} opacity="0.35" />
        <rect x="48" y="232" width="304" height="6" fill="#0E0E10" opacity="0.3" />
      </g>
      <rect
        x="49.5"
        y="233.5"
        width="301"
        height="227"
        rx="52.5"
        fill="none"
        stroke={ref("rim")}
        strokeWidth="3"
      />
      <path d={keyhole} transform="translate(0 3)" fill="#E9EBF2" opacity="0.7" />
      <path d={keyhole} fill={ref("hole")} />
      <path
        d="M200 307 a19 19 0 0 1 9.5 35.5 L214 391 H186 L190.5 342.5 A19 19 0 0 1 200 307 Z"
        fill="#050506"
      />
    </svg>
  )
}
