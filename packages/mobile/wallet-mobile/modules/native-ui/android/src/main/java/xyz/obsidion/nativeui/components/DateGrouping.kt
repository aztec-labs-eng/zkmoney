package xyz.obsidion.nativeui.components

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * Kotlin port of ios/Components/Backgrounds/DateGrouping.swift — pure date
 * bucketing / formatting helpers shared by the activity and notification lists.
 */
data class DateGroupedSection<Item>(
    val dateLabel: String,
    val items: List<Item>,
) {
    val id: String get() = dateLabel
}

object DateGrouping {
    fun label(
        date: Date,
        calendar: Calendar = Calendar.getInstance(),
        now: Date = Date(),
    ): String {
        if (isSameDay(date, now, calendar)) return "Today"
        val yesterday = (calendar.clone() as Calendar).apply {
            time = now
            add(Calendar.DAY_OF_YEAR, -1)
        }.time
        if (isSameDay(date, yesterday, calendar)) return "Yesterday"

        val sameYear = component(Calendar.YEAR, date, calendar) == component(Calendar.YEAR, now, calendar)
        val pattern = if (sameYear) "d MMMM" else "d MMMM yyyy"
        return SimpleDateFormat(pattern, Locale.getDefault()).format(date)
    }

    fun <Item> group(
        items: List<Item>,
        calendar: Calendar = Calendar.getInstance(),
        now: Date = Date(),
        by: (Item) -> Date,
    ): List<DateGroupedSection<Item>> {
        val sections = mutableListOf<DateGroupedSection<Item>>()
        var currentLabel: String? = null
        var bucket = mutableListOf<Item>()

        for (item in items) {
            val labelForItem = label(by(item), calendar, now)
            if (labelForItem != currentLabel) {
                val label = currentLabel
                if (label != null && bucket.isNotEmpty()) {
                    sections.add(DateGroupedSection(label, bucket))
                }
                currentLabel = labelForItem
                bucket = mutableListOf(item)
            } else {
                bucket.add(item)
            }
        }
        val label = currentLabel
        if (label != null && bucket.isNotEmpty()) {
            sections.add(DateGroupedSection(label, bucket))
        }
        return sections
    }

    private fun isSameDay(a: Date, b: Date, calendar: Calendar): Boolean {
        val ca = (calendar.clone() as Calendar).apply { time = a }
        val cb = (calendar.clone() as Calendar).apply { time = b }
        return ca.get(Calendar.YEAR) == cb.get(Calendar.YEAR) &&
            ca.get(Calendar.DAY_OF_YEAR) == cb.get(Calendar.DAY_OF_YEAR)
    }

    private fun component(field: Int, date: Date, calendar: Calendar): Int =
        (calendar.clone() as Calendar).apply { time = date }.get(field)
}

object TimestampDisplay {
    fun rowLabel(date: Date): String =
        SimpleDateFormat("d MMM, HH:mm", Locale.getDefault()).format(date)

    fun fullLabel(date: Date): String =
        SimpleDateFormat("d MMM yyyy, HH:mm", Locale.getDefault()).format(date)

    fun relativeShort(date: Date, now: Date = Date()): String {
        val delta = maxOf(0L, (now.time - date.time) / 1000)
        if (delta < 60) return "now"
        val minutes = delta / 60
        if (minutes < 60) return "${minutes}m ago"
        val hours = minutes / 60
        if (hours < 24) return "${hours}h ago"
        val days = hours / 24
        if (days < 7) return "${days}d ago"
        val weeks = days / 7
        return "${weeks}w ago"
    }
}

/** Mirrors the `Date.hoursAgo` / `Date.daysAgo` preview helpers. */
fun dateHoursAgo(hours: Int, calendar: Calendar = Calendar.getInstance()): Date =
    (calendar.clone() as Calendar).apply {
        time = Date()
        add(Calendar.HOUR_OF_DAY, -hours)
    }.time

fun dateDaysAgo(days: Int, calendar: Calendar = Calendar.getInstance()): Date =
    (calendar.clone() as Calendar).apply {
        time = Date()
        add(Calendar.DAY_OF_YEAR, -days)
    }.time
