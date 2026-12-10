import { describe, expect, it } from 'vitest'
import { bookParam, returnPathFrom, searchWithBook, searchWithoutBook } from './returnTo'

describe('returnPathFrom', () => {
  it('keeps the query and hash so the chosen time survives log in', () => {
    expect(returnPathFrom({ pathname: '/listing/abc', search: '?book=s1', hash: '#dates' })).toBe(
      '/listing/abc?book=s1#dates',
    )
  })

  it('falls back to home for missing or off-site paths', () => {
    expect(returnPathFrom(undefined)).toBe('/')
    expect(returnPathFrom({ pathname: '//evil.example' })).toBe('/')
    expect(returnPathFrom({ pathname: 'https://evil.example' })).toBe('/')
  })
})

describe('book param', () => {
  it('adds, reads and removes the session id without losing other params', () => {
    const withBook = searchWithBook('?utm_source=ig', 's1')
    expect(bookParam(withBook)).toBe('s1')
    expect(searchWithoutBook(withBook)).toBe('?utm_source=ig')
    expect(searchWithoutBook('?book=s1')).toBe('')
    expect(bookParam('')).toBeNull()
  })
})
