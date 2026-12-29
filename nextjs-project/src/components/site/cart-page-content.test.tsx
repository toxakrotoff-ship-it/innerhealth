/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { flushCartActivity } from '@/lib/cart-activity-client'
import { CartPageContent } from './cart-page-content'

interface MockCartLine {
  productId: string
  quantity: number
  title?: string
  price?: number
  photo?: string | null
  slug?: string | null
  hasPromoPrice?: boolean
  isPromoEligible?: boolean
  discountPrice?: number | null
}

interface MockCartStoreState {
  items: MockCartLine[]
  removeItem: (productId: string) => void
  updateQuantity: (productId: string, quantity: number) => void
  mergeItemDetails: (productId: string, details: Record<string, unknown>) => void
  clearCart: () => void
}

const mockCartStoreState: MockCartStoreState = {
  items: [
    {
      productId: 'p1',
      quantity: 1,
      title: 'Тестовый товар',
      price: 1200,
      photo: null,
      slug: 'test-item',
      hasPromoPrice: false,
      isPromoEligible: true,
      discountPrice: null,
    },
  ],
  removeItem: vi.fn(),
  updateQuantity: vi.fn(),
  mergeItemDetails: vi.fn(),
  clearCart: vi.fn(),
}

vi.mock('next/image', () => ({
  default: (props: Record<string, unknown>) => <img alt={String(props.alt ?? '')} />,
}))

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))

vi.mock('@/hooks/use-mounted', () => ({
  useMounted: () => true,
}))

vi.mock('@/store/cart-store', () => ({
  useCartStore: Object.assign(
    (selector: (state: MockCartStoreState) => unknown) => selector(mockCartStoreState),
    { getState: () => mockCartStoreState },
  ),
}))

vi.mock('@/components/site/cdek-widget', () => ({
  CdekWidget: ({ onChoose }: { onChoose: (payload: {
    deliveryMethod: 'cdek_pvz'; cityCode: number; city: string; pvzCode: string; pvzAddress: string
    tariff: { tariffCode: number; deliverySum: number; periodMin: number; periodMax: number }
  }) => void }) => <div data-testid="mock-cdek-widget">CDEK Widget
    <button type="button" onClick={() => onChoose({
      deliveryMethod: 'cdek_pvz', cityCode: 424, city: 'Казань', pvzCode: 'KZN1', pvzAddress: 'Казань, Тестовая, 1',
      tariff: { tariffCode: 136, deliverySum: 350, periodMin: 2, periodMax: 4 },
    })}>Выбрать ПВЗ в Казани</button>
  </div>,
}))

vi.mock('@/lib/cdek-widget-preload', () => ({
  warmupCdekWidget: vi.fn(),
}))

vi.mock('@/components/site/saved-address-selector', () => ({
  SavedAddressSelector: ({
    usingSavedAddress,
    onUseSavedAddress,
    onUseAnotherAddress,
  }: {
    usingSavedAddress: boolean
    onUseSavedAddress: () => void
    onUseAnotherAddress: () => void
  }) => (
    <div>
      {!usingSavedAddress ? (
        <button type="button" onClick={onUseSavedAddress}>
          Использовать сохранённый адрес
        </button>
      ) : (
        <button type="button" onClick={onUseAnotherAddress}>
          Использовать другой адрес
        </button>
      )}
    </div>
  ),
}))

vi.mock('@/components/ui/responsive-text', () => ({
  Heading2: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <h2 className={className}>{children}</h2>
  ),
}))

vi.mock('@/components/ui/scalable-spacing', () => ({
  ScalableSpacing: () => null,
}))

describe('CartPageContent delivery type switch', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    vi.stubGlobal('alert', vi.fn())
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/ozon-delivery/city')) {
        return { ok: true, json: async () => ({ city: null }) }
      }
      if (url.includes('/api/orders')) {
        return {
          ok: true,
          json: async () => ({ confirmationUrl: null }),
        }
      }
      if (url.includes('/api/account/addresses')) {
        return {
          ok: true,
          json: async () => [],
        }
      }
      if (url.includes('/api/cdek/calculator')) {
        return {
          ok: true,
          json: async () => ({ tariffs: [] }),
        }
      }
      return {
        ok: true,
        json: async () => [],
      }
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  it('uses pickup by default and mounts CDEK widget only after selecting delivery', async () => {
    const user = userEvent.setup({ document })
    render(
      <CartPageContent pickupAddress="г. Москва, набережная Новикова-Прибоя, 6 к4, 2-й этаж, офис Inner Health" />
    )

    const [pickupRadio, cdekRadio] = screen.getAllByRole('radio') as HTMLInputElement[]
    expect(pickupRadio.checked).toBe(true)
    expect(cdekRadio.checked).toBe(false)

    expect(screen.queryByTestId('mock-cdek-widget')).not.toBeInTheDocument()
    expect(
      screen.getByText('г. Москва, набережная Новикова-Прибоя, 6 к4, 2-й этаж, офис Inner Health')
    ).toBeInTheDocument()

    await user.click(cdekRadio)
    expect(cdekRadio.checked).toBe(true)
    expect(pickupRadio.checked).toBe(false)
    expect(screen.getByTestId('mock-cdek-widget')).toBeVisible()
  })

  it('hides Ozon when the server reports it unavailable', async () => {
    render(<CartPageContent />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/ozon-delivery/status', expect.any(Object)))
    expect(screen.queryByText('Доставка Ozon в пункт выдачи')).not.toBeInTheDocument()
  })

  it('captures disabled submit attempts and a background snapshot without sending form contents', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const path = String(input)
      const data = path.includes('/ozon-delivery/status') ? { enabled: true }
        : path.includes('/checkout/session') ? { sessionId: 'test-session' } : {}
      return { ok: true, json: async () => data }
    })
    render(<CartPageContent brandId="inner" />)
    const ozon = await screen.findByText('Доставка Ozon в пункт выдачи')
    await act(async () => { fireEvent.click(ozon) })
    const button = screen.getByText('Оформить заказ')
    expect(button).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'private-test-name' } })
    fireEvent.pointerUp(button, { button: 0 })
    fireEvent.pointerUp(button, { button: 0 })
    await flushCartActivity()
    const activity = () => fetchMock.mock.calls
      .filter(([url]) => String(url).includes('/checkout/session/test-session/activity'))
      .flatMap(([, request]) => JSON.parse(request.body).events)
    const blocked = () => activity().filter(event => event.action === 'checkout_submit_blocked')
    expect(blocked().map(event => event.data.reason)).toEqual(['privacy_not_accepted', 'missing_ozon_quote'])
    fireEvent.keyDown(screen.getByLabelText('Имя'), { key: 'Enter' })
    window.dispatchEvent(new Event('pagehide'))
    await flushCartActivity()
    expect(blocked()).toHaveLength(2)
    expect(activity()).toContainEqual(expect.objectContaining({
      action: 'checkout_form_hidden', data: { accepted: false, deliveryReady: false, contactReady: false, deliveryMethod: 'ozon_pvz' },
    }))
    expect(JSON.stringify(activity())).not.toContain('private-test-name')
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/orders'))).toBe(false)
  })

  it('requires a fresh Ozon quote, adds its price, and sends the verified point reference', async () => {
    const point = { id: 123, name: 'Пункт Ozon', address: 'Москва, Тверская, 10' }
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      const payload = url.includes('/ozon-delivery/status') ? { enabled: true }
        : url.includes('/ozon-delivery/city') ? { city: null }
        : url.includes('/ozon-delivery/points') ? { points: [point] }
          : url.includes('/ozon-delivery/quote') ? {
              point, quoteToken: 'quote-123', deliverySum: 250, estimatedDeliveryDays: 3,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            }
            : url.includes('/api/orders') ? { confirmationUrl: null } : []
      return { ok: true, json: async () => payload }
    })
    render(<CartPageContent brandId="inner" />)
    fireEvent.click(await screen.findByText('Доставка Ozon в пункт выдачи'))
    fireEvent.click(screen.getByText('Заполнить вручную'))
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'Иван' } })
    fireEvent.change(screen.getByLabelText('Телефон'), { target: { value: '+7 (999) 123-45-67' } })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ivan@example.com' } })
    fireEvent.click(screen.getByRole('checkbox'))
    expect(screen.getByText('Оформить заказ')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Город доставки Ozon'), { target: { value: 'Москва' } })
    fireEvent.click(screen.getByText('Найти пункты'))
    fireEvent.click(await screen.findByText('Пункт Ozon'))
    fireEvent.click(screen.getByText('Рассчитать доставку Ozon'))
    await waitFor(() => expect(screen.getByText('Оформить заказ')).toBeEnabled())
    expect(screen.getByText('1 450 ₽')).toBeVisible()
    fireEvent.change(screen.getByLabelText('Телефон'), { target: { value: '+7 (999) 765-43-21' } })
    expect(screen.getByText('Оформить заказ')).toBeDisabled()
    expect(screen.getByText('Требуется расчёт')).toBeVisible()
    fireEvent.click(screen.getByText('Рассчитать доставку Ozon'))
    await waitFor(() => expect(screen.getByText('Оформить заказ')).toBeEnabled())
    fireEvent.click(screen.getByText('Оформить заказ'))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/orders'))).toBe(true))
    const request = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/orders'))!
    const payload = JSON.parse(String(request[1].body))
    expect(payload.total).toBe(1450)
    expect(payload.deliverySum).toBe(250)
    expect(payload.shipping).toMatchObject({ deliveryMethod: 'ozon_pvz', ozonDeliveryPointId: 123, ozonQuoteToken: 'quote-123', address: point.address })
    expect(payload.shipping).not.toHaveProperty('cdekCityCode')
  })

  it('keeps the customer city when switching from CDEK to Ozon and loads only that city', async () => {
    const point = { id: 123, name: 'Пункт Ozon в Казани', address: 'Казань, Тестовая, 1' }
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      const payload = url.includes('/ozon-delivery/status') ? { enabled: true }
        : url.includes('/ozon-delivery/city') ? { city: null }
          : url.includes('/ozon-delivery/points') ? { points: [point] } : []
      return { ok: true, json: async () => payload }
    })
    render(<CartPageContent brandId="inner" />)
    await screen.findByText('Доставка Ozon в пункт выдачи')
    fireEvent.click(screen.getByLabelText('Доставка (СДЭК)'))
    fireEvent.click(await screen.findByText('Выбрать ПВЗ в Казани'))
    fireEvent.click(screen.getByText('Доставка Ozon в пункт выдачи'))
    fireEvent.click(screen.getByText('Заполнить вручную'))
    expect(screen.getByLabelText('Город доставки Ozon')).toHaveValue('Казань')
    await screen.findByText('Пункт Ozon в Казани')
    const pointRequests = fetchMock.mock.calls.filter(([url]) => String(url).includes('/ozon-delivery/points'))
    expect(pointRequests).toHaveLength(1)
    expect(new URL(String(pointRequests[0][0]), 'https://example.com').searchParams.get('city')).toBe('Казань')
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/ozon-delivery/city'))).toBe(false)
  })

  it('renders required name field and keeps it empty by default', async () => {
    await act(async () => { render(<CartPageContent pickupAddress="Тестовый адрес" />) })

    const nameInput = screen.getByLabelText('Имя') as HTMLInputElement
    expect(nameInput).toBeInTheDocument()
    expect(nameInput.value).toBe('')
    expect(nameInput.required).toBe(true)
  })

  it('submits shipping.fullName from the name field', async () => {
    const user = userEvent.setup({ document })
    render(<CartPageContent pickupAddress="г. Москва, Тестовый адрес" />)

    await user.type(screen.getByLabelText('Имя'), 'Иванов Иван Иванович')
    await user.type(screen.getByLabelText('Телефон'), '+7 (999) 123-45-67')
    await user.type(screen.getByLabelText('Email'), 'ivanov@example.com')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByText('Оформить заказ'))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/orders',
        expect.objectContaining({
          method: 'POST',
          body: expect.any(String),
        })
      )
    })

    const orderRequest = fetchMock.mock.calls.find(([url]) => String(url) === '/api/orders')
    expect(orderRequest).toBeTruthy()
    const requestInit = orderRequest?.[1] as RequestInit
    const payload = JSON.parse(String(requestInit.body))
    expect(payload.shipping.fullName).toBe('Иванов Иван Иванович')
    expect(payload.shipping.city).toBe('Москва')
    expect(payload.shipping.address).toBe('г. Москва, Тестовый адрес')
    expect(payload.shipping.deliveryMethod).toBe('pickup')
  })

  it('does not submit when required name field is empty', async () => {
    const user = userEvent.setup({ document })
    render(<CartPageContent pickupAddress="Тестовый адрес" />)

    await user.type(screen.getByLabelText('Телефон'), '+7 (999) 123-45-67')
    await user.type(screen.getByLabelText('Email'), 'ivanov@example.com')
    await user.click(screen.getByRole('checkbox'))

    const submitButton = screen.getByText('Оформить заказ')
    const form = submitButton.closest('form')
    expect(form).not.toBeNull()
    expect(form?.checkValidity()).toBe(false)

    await user.click(submitButton)

    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/orders',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('uses calculator tariffs for saved cdek_door addresses without widget service recalculation', async () => {
    const user = userEvent.setup({ document })
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.includes('/api/account/addresses')) {
        return {
          ok: true,
          json: async () => ([
            {
              id: 'addr-1',
              label: 'Дом',
              city: 'Москва',
              postalCode: '101000',
              addressLine: 'ул. Тверская, д. 1',
              deliveryMethod: 'cdek_door',
              cdekCityCode: 44,
              cdekCityUuid: 'b308dcad-dbf0-4b22-bf2b-efca9f72ae38',
              cdekPvzCode: null,
              street: 'ул. Тверская',
              house: '1',
              apartment: '12',
              entrance: '',
              floor: '',
              intercom: '',
            },
          ]),
        }
      }

      if (url.includes('/api/cdek/calculator')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { deliveryKind?: string }
        return {
          ok: true,
          json: async () => ({
            tariffs:
              body.deliveryKind === 'address'
                ? [{ tariffCode: 137, deliverySum: 450, periodMin: 2, periodMax: 4 }]
                : [],
          }),
        }
      }

      if (url.includes('/api/orders')) {
        return {
          ok: true,
          json: async () => ({ confirmationUrl: null }),
        }
      }

      if (url.includes('/api/cdek-widget/service')) {
        throw new Error('saved cdek_door flow should not call widget service')
      }

      return {
        ok: true,
        json: async () => [],
      }
    })

    render(<CartPageContent pickupAddress="г. Москва, Тестовый адрес" canUseSavedAddresses />)

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/account/addresses',
        expect.objectContaining({
          credentials: 'include',
          cache: 'no-store',
        })
      )
    })

    await user.click(screen.getByText('Использовать сохранённый адрес'))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/cdek/calculator',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"deliveryKind":"address"'),
        })
      )
    })

    await user.type(screen.getByLabelText('Имя'), 'Иванов Иван Иванович')
    await user.type(screen.getByLabelText('Телефон'), '+7 (999) 123-45-67')
    await user.type(screen.getByLabelText('Email'), 'ivanov@example.com')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByText('Оформить заказ'))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/orders',
        expect.objectContaining({
          method: 'POST',
          body: expect.any(String),
        })
      )
    })

    const orderRequest = fetchMock.mock.calls.find(([url]) => String(url) === '/api/orders')
    expect(orderRequest).toBeTruthy()
    const requestInit = orderRequest?.[1] as RequestInit
    const payload = JSON.parse(String(requestInit.body))

    expect(payload.shipping.deliveryMethod).toBe('cdek_door')
    expect(payload.shipping.cdekCityCode).toBe(44)
    expect(payload.shipping.cdekCityUuid).toBe('b308dcad-dbf0-4b22-bf2b-efca9f72ae38')
    expect(payload.shipping.cdekTariffCode).toBe(137)
    expect(payload.shipping.doorAddress).toEqual({
      street: 'ул. Тверская',
      house: '1',
      apartment: '12',
      entrance: undefined,
      floor: undefined,
      intercom: undefined,
    })
    expect(screen.queryByText('Не удалось определить тариф СДЭК до двери')).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/cdek-widget/service'))).toBe(false)
  })
})
