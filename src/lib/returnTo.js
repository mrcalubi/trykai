/**
 * Where to send someone after log in or sign-up, and how a signed-out guest's
 * chosen time survives that trip (DECISIONS.md, 10 December 2026). The listing
 * page adds ?book=<session id> to its own address before sending a guest to
 * /login; after log in (or the sign-up code, or the email link) they land back
 * on the listing and checkout reopens for that time.
 */

export const BOOK_PARAM = 'book'

/** pathname + search + hash from a router location, only ever on this site. */
export function returnPathFrom(from) {
  const path = from?.pathname
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return '/'
  const search = typeof from.search === 'string' ? from.search : ''
  const hash = typeof from.hash === 'string' ? from.hash : ''
  return `${path}${search}${hash}`
}

export function searchWithBook(search, sessionId) {
  const params = new URLSearchParams(search ?? '')
  params.set(BOOK_PARAM, String(sessionId))
  return `?${params.toString()}`
}

export function searchWithoutBook(search) {
  const params = new URLSearchParams(search ?? '')
  params.delete(BOOK_PARAM)
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}

export function bookParam(search) {
  const value = new URLSearchParams(search ?? '').get(BOOK_PARAM)
  return value && value.trim() ? value.trim() : null
}
