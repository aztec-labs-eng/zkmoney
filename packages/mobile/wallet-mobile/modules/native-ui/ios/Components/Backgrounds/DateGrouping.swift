import Foundation

struct DateGroupedSection<Item>: Identifiable {
    var id: String { dateLabel }
    let dateLabel: String
    let items: [Item]
}

enum DateGrouping {
    static func label(
        for date: Date,
        calendar: Calendar = .current,
        now: Date = .now
    ) -> String {
        if calendar.isDateInToday(date) { return "Today" }
        if calendar.isDateInYesterday(date) { return "Yesterday" }

        let formatter = DateFormatter()
        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        formatter.dateFormat = sameYear ? "d MMMM" : "d MMMM yyyy"
        return formatter.string(from: date)
    }

    static func group<Item>(
        _ items: [Item],
        by keyPath: KeyPath<Item, Date>,
        calendar: Calendar = .current,
        now: Date = .now
    ) -> [DateGroupedSection<Item>] {
        var sections: [DateGroupedSection<Item>] = []
        var currentLabel: String?
        var bucket: [Item] = []

        for item in items {
            let labelForItem = label(for: item[keyPath: keyPath], calendar: calendar, now: now)
            if labelForItem != currentLabel {
                if let currentLabel, !bucket.isEmpty {
                    sections.append(DateGroupedSection(dateLabel: currentLabel, items: bucket))
                }
                currentLabel = labelForItem
                bucket = [item]
            } else {
                bucket.append(item)
            }
        }
        if let currentLabel, !bucket.isEmpty {
            sections.append(DateGroupedSection(dateLabel: currentLabel, items: bucket))
        }
        return sections
    }
}

enum TimestampDisplay {
    static func rowLabel(for date: Date) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "d MMM, HH:mm"
        return formatter.string(from: date)
    }

    static func fullLabel(for date: Date) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "d MMM yyyy, HH:mm"
        return formatter.string(from: date)
    }

    static func relativeShort(_ date: Date, now: Date = .now) -> String {
        let delta = Int(max(0, now.timeIntervalSince(date)))
        if delta < 60 { return "now" }
        let minutes = delta / 60
        if minutes < 60 { return "\(minutes)m ago" }
        let hours = minutes / 60
        if hours < 24 { return "\(hours)h ago" }
        let days = hours / 24
        if days < 7 { return "\(days)d ago" }
        let weeks = days / 7
        return "\(weeks)w ago"
    }
}

extension Date {
    static func hoursAgo(_ hours: Int, calendar: Calendar = .current) -> Date {
        calendar.date(byAdding: .hour, value: -hours, to: .now) ?? .now
    }

    static func daysAgo(_ days: Int, calendar: Calendar = .current) -> Date {
        calendar.date(byAdding: .day, value: -days, to: .now) ?? .now
    }
}
