/** @vitest-environment jsdom */
import { expect, it, vi } from 'vitest'
import { currentVisit } from './visit'

it('keeps the first channel on navigation, reloads and across tabs until 30 minutes of inactivity', async () => {
  vi.useFakeTimers()
  try {
    history.replaceState({}, '', '/?utm_medium=cpc')
    const first = currentVisit()
    expect(first?.channel).toBe('paid')
    expect(first?.id).toMatch(/^v1-[a-f0-9-]{36}$/)
    history.replaceState({}, '', '/cart')
    vi.resetModules()
    const { currentVisit: afterReload } = await import('./visit')
    vi.advanceTimersByTime(29 * 60000)
    expect(afterReload()).toMatchObject({ channel: 'paid', id: first?.id })
    vi.advanceTimersByTime(30 * 60000)
    const expired = afterReload()
    expect(expired?.id).not.toBe(first?.id)
    expect(expired?.channel).toBe('direct')
  } finally {
    vi.useRealTimers()
    localStorage.clear()
    history.replaceState({}, '', '/')
  }
})
