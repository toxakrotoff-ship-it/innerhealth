import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { B2bForm } from './b2b-form'
import { wholesaleConsentUrl, wholesaleConsentVersion } from '@/lib/wholesale/consent'

const orderItems = [{ id: 'beef-105', title: 'Говяжий бульон · 105 г', quantity: 1, price: 700, retail: 1400 }]

describe('B2B consent', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('does not change the price list form', () => {
    render(<B2bForm successMessage="Готово" />)
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.getByRole('button')).toBeEnabled()
  })

  it('requires explicit consent for each order and sends the linked document version', async () => {
    const post = vi.fn().mockResolvedValue(Response.json({ success: true, orderTotal: 700 }))
    vi.stubGlobal('fetch', post)
    render(<B2bForm orderItems={orderItems} successMessage="Готово" />)
    const checkbox = screen.getByRole('checkbox')
    expect(screen.getByText('Даю', { exact: false })).toHaveTextContent('Даю согласие на обработку персональных данных.')
    const send = screen.getByRole('button')
    expect(checkbox).toBeRequired()
    expect(checkbox).not.toBeChecked()
    expect(send).toBeDisabled()
    expect(screen.getByText('согласие на обработку персональных данных'))
      .toHaveAttribute('href', wholesaleConsentUrl)
    expect(screen.getByText('Политика конфиденциальности')).toHaveAttribute('href', '/privacy')

    fireEvent.change(screen.getByLabelText(/^Имя/), { target: { value: 'Анна Иванова' } })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Специалист' } })
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'user@gmail.com' } })
    fireEvent.change(screen.getByLabelText(/^Телефон/), { target: { value: '+79991234567' } })
    fireEvent.click(checkbox)
    expect(send).toBeEnabled()
    fireEvent.click(checkbox)
    expect(send).toBeDisabled()
    fireEvent.submit(send.closest('form')!)
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(checkbox)
    fireEvent.click(send)
    expect(await screen.findByText('Готово')).toBeInTheDocument()
    expect(JSON.parse(post.mock.calls[0][1].body)).toMatchObject({ consent: true, consentVersion: wholesaleConsentVersion })
  })
})
