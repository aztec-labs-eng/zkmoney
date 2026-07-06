import SwiftUI
import UIKit

/// What identity a protected payment is bound to. Lives at file scope so the
/// binding type can be carried across views (drafts, success props) without
/// dragging a view's namespace along.
enum PaymentBindingType: Hashable {
    case xHandle
    case email

    /// Bridge → enum. Falls back to `.email` on unknown input (matches the
    /// pre-redesign implicit behavior in `SendFundsLinkContentView`); never
    /// strands the UI.
    init(bridgeString: String) {
        switch bridgeString {
        case "x": self = .xHandle
        case "email": self = .email
        default:
            print("[PaymentLinkDomain] Unknown validationType '\(bridgeString)', defaulting to .email")
            self = .email
        }
    }

    var bridgeString: String {
        switch self {
        case .xHandle: return "x"
        case .email:   return "email"
        }
    }

    var label: String {
        switch self {
        case .xHandle: return "X handle"
        case .email:   return "Email address"
        }
    }

    var fieldLabel: String {
        switch self {
        case .xHandle: return "X Username"
        case .email:   return "Email address"
        }
    }

    var placeholder: String {
        switch self {
        case .xHandle: return "@username"
        case .email:   return "you@example.com"
        }
    }

    var keyboardType: UIKeyboardType {
        switch self {
        case .xHandle: return .default
        case .email:   return .emailAddress
        }
    }
}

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

    /// Bridge int → enum. Falls back to `.sevenDays` on unknown input.
    init(days: Int) {
        switch days {
        case 7:  self = .sevenDays
        case 15: self = .fifteenDays
        case 30: self = .thirtyDays
        case 60: self = .sixtyDays
        default:
            print("[PaymentLinkDomain] Unknown expirationDays '\(days)', defaulting to 7")
            self = .sevenDays
        }
    }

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

    /// Short form used in confirmation summary rows.
    var shortLabel: String {
        switch self {
        case .sevenDays:   return "in 7 days"
        case .fifteenDays: return "in 15 days"
        case .thirtyDays:  return "in 30 days"
        case .sixtyDays:   return "in 60 days"
        case .testShort:   return "~5 min (test)"
        }
    }
}

/// Draft passed from `PaymentLinkAmountView` → `PaymentLinkConfirmSheet`.
struct PaymentLinkDraft: Identifiable, Equatable {
    let id = UUID()
    let amount: Double
    /// Optional memo, carried through to `onCreateLink`/`onSendTap` and shown
    /// on the success screen. Not displayed on the confirm sheet.
    let note: String
    let senderName: String
    let senderHandle: String
    let isProtected: Bool
    let bindingType: PaymentBindingType
    let bindingValue: String
    let expiration: PaymentLinkExpiration
}
