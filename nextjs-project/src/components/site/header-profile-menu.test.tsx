/**
 * @vitest-environment jsdom
 */
import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HeaderProfileMenu } from './header-profile-menu'

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

vi.mock('next-auth/react', () => ({
  signOut: vi.fn(),
}))

describe('HeaderProfileMenu', () => {
  it('uses a brand-scoped admin link for authenticated admin users', () => {
    render(<HeaderProfileMenu isAuthenticated role="ADMIN" />)

    fireEvent.click(screen.getByTitle('Управление сайтом'))
    const adminLink = screen.getByText('Управление сайтом').closest('a')

    expect(adminLink).toHaveAttribute('href', '/admin/inner')
  })

  it('uses the server-provided brand and custom admin path', () => {
    render(<HeaderProfileMenu isAuthenticated role="ADMIN" adminHref="/manage/sprint-power" />)
    fireEvent.click(screen.getByTitle('Управление сайтом'))
    expect(screen.getByText('Управление сайтом').closest('a')).toHaveAttribute('href', '/manage/sprint-power')
  })
})

describe('Packing navigation', () => {
  it('shows the packing workspace without buyer or administration links for a packer', () => {
    render(<HeaderProfileMenu isAuthenticated role="PACKER" showPacking />)
    fireEvent.click(screen.getByTitle('Сборка заказов'))
    expect(screen.getByText('Сборка заказов').closest('a')).toHaveAttribute('href', '/packing')
    expect(document.querySelectorAll('[role=menuitem]')).toHaveLength(2)
  })
  it('lets editors retain their other tools when packing is granted or removed', () => {
    const view = render(<HeaderProfileMenu isAuthenticated role="WRITER" showPacking />)
    fireEvent.click(screen.getByTitle('Личный кабинет'))
    expect(screen.getByText('Сборка заказов').closest('a')).toHaveAttribute('href', '/packing')
    view.rerender(<HeaderProfileMenu isAuthenticated role="WRITER" />)
    expect(screen.queryByText('Сборка заказов')).toBeNull()
    expect(screen.getByText('Редактировать профиль').closest('a')).toHaveAttribute('href', '/account')
  })
})
