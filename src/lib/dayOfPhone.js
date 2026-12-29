const LOCAL_RE = /^[3689]\d{7}$/

export function parseDayOfPhone(value) {
  const digits = String(value ?? '').replace(/\D/g, '')
  let local = digits
  if (digits.startsWith('65') && digits.length === 10) local = digits.slice(2)
  if (!LOCAL_RE.test(local)) return null
  return `+65${local}`
}

export function dayOfPhoneLocal(value) {
  const stored = parseDayOfPhone(value)
  return stored ? stored.slice(3) : ''
}

/** "9123 4567" for the settings field. Unfinished numbers keep what was typed. */
export function formatDayOfPhone(value) {
  const raw = String(value ?? '').trim()
  const digits = dayOfPhoneLocal(raw) || raw.replace(/\D/g, '')
  if (!digits) return raw
  return digits.length > 4 ? `${digits.slice(0, 4)} ${digits.slice(4)}` : digits
}

export function telHref(value) {
  const stored = parseDayOfPhone(value)
  return stored ? `tel:${stored}` : ''
}

export function whatsappHref(value) {
  const stored = parseDayOfPhone(value)
  return stored ? `https://wa.me/${stored.slice(1)}` : ''
}

export function isDayOfContactWindow(startsAt, durationMins, now = Date.now()) {
  const start = new Date(startsAt ?? '').getTime()
  if (Number.isNaN(start)) return false
  const minutes = Number(durationMins) > 0 ? Number(durationMins) : 120
  return now >= start - 24 * 60 * 60 * 1000 && now <= start + minutes * 60 * 1000
}

/** The number is optional, so an empty field is fine. */
export function dayOfPhoneError(value) {
  const raw = String(value ?? '').trim()
  if (!raw || parseDayOfPhone(raw)) return ''
  if (raw.replace(/\D/g, '').length === 8) {
    return 'Use an 8-digit Singapore number starting with 3, 6, 8 or 9.'
  }
  return 'Enter an 8-digit Singapore number.'
}
