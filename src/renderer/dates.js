// SQLite CURRENT_TIMESTAMP is UTC ("YYYY-MM-DD HH:MM:SS"); show and group it in the computer's local time.
export function parseDbTime(str) {
  return new Date(String(str).replace(' ', 'T') + 'Z')
}

// Local calendar day as "YYYY-MM-DD" (toISOString() would give the UTC day).
export function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
