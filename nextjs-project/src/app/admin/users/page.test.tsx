import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import AdminUsersPage from './page'

const users = ['ADMIN', 'PACKER', 'PARTNER', 'USER', 'WRITER'].map(role => ({
  id: role.toLowerCase(), role, email: role.toLowerCase() + '@example.org',
  name: null, canPack: false, isCurrentUser: role === 'ADMIN', createdAt: '2026-12-01T10:00:00Z',
}))

afterEach(() => vi.unstubAllGlobals())

describe('Admin packing grants', () => {
  it('exposes only the editor checkbox in both layouts and refreshes the grant', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json(users))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json(users.map(user => ({ ...user, canPack: user.role === 'WRITER' }))))
    vi.stubGlobal('fetch', fetcher)
    render(<AdminUsersPage />)
    const checks = await screen.findAllByLabelText('Доступ к сборке')
    expect(checks).toHaveLength(2)
    for (const checkbox of checks) {
      expect(checkbox.parentElement?.parentElement?.querySelector('select')?.value).toBe('WRITER')
    }
    fireEvent.click(checks[0])
    await waitFor(() => expect(screen.getAllByLabelText('Доступ к сборке')[0]).toBeChecked())
    expect(fetcher.mock.calls[1][0]).toBe('/api/admin/users/writer')
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ canPack: true })
  })

  it('drops an unsaved grant when switching the new account from editor to another role', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json([])))
    render(<AdminUsersPage />)
    fireEvent.click((await screen.findAllByText('Добавить пользователя'))[0])
    const select = document.querySelector('form select')!
    expect(screen.queryByLabelText('Доступ к сборке')).toBeNull()
    fireEvent.change(select, { target: { value: 'WRITER' } })
    fireEvent.click(screen.getByLabelText('Доступ к сборке'))
    expect(screen.getByLabelText('Доступ к сборке')).toBeChecked()
    for (const role of ['PARTNER', 'USER', 'PACKER', 'ADMIN']) {
      fireEvent.change(select, { target: { value: role } })
      expect(screen.queryByLabelText('Доступ к сборке')).toBeNull()
    }
    fireEvent.change(select, { target: { value: 'WRITER' } })
    expect(screen.getByLabelText('Доступ к сборке')).not.toBeChecked()
  })
})
