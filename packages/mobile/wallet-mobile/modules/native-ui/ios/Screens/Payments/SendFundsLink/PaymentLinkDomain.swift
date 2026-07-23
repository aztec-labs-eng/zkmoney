/// Length of time before a payment-link expires.
enum PaymentLinkExpiration: Hashable, CaseIterable {
    case sevenDays
    case fifteenDays
    case thirtyDays
    case sixtyDays
    /// Dev-only short window. `days` returns the sentinel `0` carried across
    /// the bridge; the RN boundary (`__DEV__`-gated) maps it to a ~5-min
    /// `expirySecondsOverride`. Offered only when `showTestExpiryOption` is
    /// set, and never produced by `init(days:)` (the sentinel never round-
    /// trips back into the day path).
    case testShort

    var days: Int {
        switch self {
        case .sevenDays:   return 7
        case .fifteenDays: return 15
        case .thirtyDays:  return 30
        case .sixtyDays:   return 60
        case .testShort:   return 0
        }
    }

    var label: String {
        switch self {
        case .sevenDays:   return "Expire in 7 days"
        case .fifteenDays: return "Expire in 15 days"
        case .thirtyDays:  return "Expire in 30 days"
        case .sixtyDays:   return "Expire in 60 days"
        case .testShort:   return "Expire in ~5 min (test)"
        }
    }

}
