const DATE = /^\d{4}-\d{2}-\d{2}$/

/** Problems that fail CI: an entry without GitHub owners or an expiry date, a bad regex, or an expired entry. */
export function quarantineErrors(entries, today) {
  const errors = []
  for (const entry of entries) {
    const name = `"${entry.regex}"`
    for (const field of ["regex", "error_regex"]) {
      if (entry[field] === undefined) continue
      try {
        new RegExp(entry[field])
      } catch (error) {
        errors.push(`${name}: ${field} is not a valid regex: ${error.message}`)
      }
    }
    if (!Array.isArray(entry.github) || entry.github.length === 0)
      errors.push(`${name}: list at least one GitHub login under github`)
    if (!DATE.test(String(entry.expires ?? "")))
      errors.push(`${name}: set expires to a YYYY-MM-DD date`)
    else if (entry.expires < today)
      errors.push(
        `${name}: quarantine expired on ${entry.expires}; fix or remove the test, then delete the entry`,
      )
  }
  return errors
}
