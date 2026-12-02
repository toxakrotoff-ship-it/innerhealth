import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { YcpOrderPanel } from './ycp-order-panel'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const detail = {
  externalOrderId: 'external-order', externalOrderNumber: 123, state: 'placed',
  paymentMethod: 'on_delivery', refundRequired: true, trackingUrl: 'https://example.com/track', barcodeUrl: null,
  units: [{ productId: 'p1', orderItemId: 'unit-1', title: 'Коллаген' }, { productId: 'p1', orderItemId: 'unit-2', title: 'Коллаген' }],
}

describe('YCP admin order panel', () => {
  it('shows payment on delivery and refund reconciliation and sends a code for the selected unit only', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => detail })
    vi.stubGlobal('fetch', fetchMock)
    render(<YcpOrderPanel orderId="local-order" />)
    expect(await screen.findByText('Оплата при получении')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Проверьте возврат оплаты')
    fireEvent.click(screen.getByText('Коды «Честного знака» — по одному на единицу'))
    const inputs = screen.getAllByPlaceholderText('Полный код с криптохвостом')
    expect(inputs).toHaveLength(2)
    fireEvent.change(inputs[1], { target: { value: 'marking-code-with-crypto' } })
    fireEvent.click(screen.getByText('Передать заполненные коды'))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/admin/ycp/orders/local-order', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ action: 'marking-codes', items: [{ order_item_id: 'unit-2', marking_code: 'marking-code-with-crypto' }] }),
    })))
  })

  it('does not call cancellation when the administrator dismisses confirmation', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => detail })
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<YcpOrderPanel orderId="local-order" />)
    fireEvent.click(await screen.findByText('Отменить заказ в Яндексе'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
