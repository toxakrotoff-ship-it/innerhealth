import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AdminBrandProvider } from '@/app/admin/context/admin-brand'
import { AdminBasePathProvider } from '@/app/admin/context/admin-base-path'
import OnecExchangePage from './page'
import OnecEventPage from './[id]/page'

vi.mock('next/link', () => ({ default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={href} {...props}>{children}</a> }))
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'event-1' }) }))

const eventFixture = {
  id: 'event-1', sourceId: 'order-1', status: 'FAILED', payload: { orderNumber: 123, items: [] },
  attemptCount: 5, attemptsInCycle: 5, needsReconciliation: true, lastErrorCode: 'TIMEOUT',
  nextAttemptAt: '2026-12-01T10:00:00Z', createdAt: '2026-12-01T09:00:00Z', externalDocumentId: null,
  idempotencyKey: 'same-operation', manualRetries: [],
}
const response = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response
const page = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 30 })

beforeAll(() => {
  // The shared test setup spreads CSSStyleDeclaration and omits its prototype methods.
  const original = window.getComputedStyle
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => {
    const style = original(element)
    return Object.assign(style, { getPropertyValue: (name: string) => String(Reflect.get(style, name) || '') })
  })
})
afterAll(() => vi.restoreAllMocks())

function wrap(children: React.ReactNode, brand: 'inner' | 'sprint-power' = 'inner') {
  return <AdminBrandProvider value={brand}><AdminBasePathProvider value="backoffice">{children}</AdminBasePathProvider></AdminBrandProvider>
}

beforeEach(() => {
  global.fetch = vi.fn().mockImplementation(async (url: string) => {
    if (url.includes('/attempts?')) return response(page([{ id: 'attempt-1', number: 5, kind: 'RECONCILE', status: 'UNKNOWN', errorCode: 'RESULT_PENDING', startedAt: '2026-12-01T09:00:00Z', finishedAt: null }]))
    if (url.includes('/products/suggest?')) return response([{ id: 'product-1', title: 'Коллаген', sku: 'SKU-1' }])
    if (url.includes('/products?')) return response(page([]))
    if (url.includes('/events/event-1?')) return response(eventFixture)
    return response(page([eventFixture]))
  })
})

describe('1C admin screens', () => {
  it('renders the queue and links to an event using the secret admin path and selected storefront', async () => {
    render(wrap(<OnecExchangePage />, 'sprint-power'))
    const link = await screen.findByRole('link', { name: 'Заказ №123' })
    expect(link).toHaveAttribute('href', '/backoffice/sprint-power/integrations/onec/event-1')
    expect(screen.getByText('Требуется сверка')).toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls[0][0]).toContain('brand=sprint-power')
  })

  it('applies status and order filters and resets pagination', async () => {
    render(wrap(<OnecExchangePage />))
    await screen.findByText('Заказ №123')
    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'FAILED' } })
    fireEvent.change(screen.getByLabelText('Номер заказа'), { target: { value: '№ 123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('status=FAILED&orderNumber=123'))).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }))
    await waitFor(() => expect(String(vi.mocked(fetch).mock.calls.at(-1)![0])).not.toContain('orderNumber'))
  })

  it('shows an empty state and handles failed loads', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response(page([])))
    render(wrap(<OnecExchangePage />))
    expect(await screen.findByText('Событий не найдено')).toBeInTheDocument()
    vi.mocked(fetch).mockResolvedValueOnce(response({ error: 'Журнал недоступен' }, false))
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Журнал недоступен')
    expect(screen.getByRole('button', { name: 'Загрузить снова' })).toBeInTheDocument()
  })

  it('discards a late response after switching the storefront', async () => {
    let finish!: (value: Response) => void
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const view = render(wrap(<OnecExchangePage />))
    view.rerender(wrap(<OnecExchangePage />, 'sprint-power'))
    await screen.findByText('Заказ №123')
    await act(async () => finish(response(page([{ ...eventFixture, payload: { orderNumber: 999 } }]))))
    await waitFor(() => expect(screen.queryByText('Заказ №999')).not.toBeInTheDocument())
    expect(screen.getByText('Заказ №123')).toBeInTheDocument()
  })

  it('searches products and saves an explicit mapping without changing existing links', async () => {
    render(wrap(<OnecExchangePage />))
    fireEvent.click(screen.getByRole('tab', { name: 'Соответствия товаров' }))
    fireEvent.change(screen.getByLabelText('Название или артикул'), { target: { value: 'Коллаген' } })
    fireEvent.click(screen.getByRole('button', { name: 'Найти товар' }))
    await screen.findByRole('option', { name: 'Коллаген · SKU-1' })
    fireEvent.change(screen.getByLabelText('Товар сайта'), { target: { value: 'product-1' } })
    fireEvent.change(screen.getByLabelText('ID товара в 1С'), { target: { value: 'external-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить соответствие' }))
    expect(await screen.findByText('Соответствие сохранено')).toBeInTheDocument()
    const call = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(call[0]).toBe('/api/admin/integrations/onec/products?brand=inner')
    expect(JSON.parse(call[1]!.body as string)).toEqual({ productId: 'product-1', externalId: 'external-1' })
  })

  it('shows source data and attempt history, and requeues a failed event once', async () => {
    let retryCount = 0
    let current = { ...eventFixture }
    const initial = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method === 'POST') { retryCount++; current = { ...current, status: 'PENDING' }; return response(current) }
      if (String(url).includes('/events/event-1?')) return response(current)
      return initial(url, init)
    })
    render(wrap(<OnecEventPage />))
    await screen.findByRole('heading', { name: 'Заказ №123' })
    expect(await screen.findByText('Сверка результата')).toBeInTheDocument()
    expect(screen.getByText(/Результат предыдущей отправки неизвестен/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Исходные данные события'))
    expect(screen.getByText(/Ключ операции: same-operation/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Повторить обработку' }))
    expect(await screen.findByText('Событие поставлено в очередь повторно')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Повторить обработку' })).not.toBeInTheDocument())
    expect(retryCount).toBe(1)
    const call = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(JSON.parse(call[1]!.body as string)).toEqual({ expectedAttemptCount: 5 })
  })

  it('does not show a retry action for a successfully completed event', async () => {
    const initial = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation((url, init) => String(url).includes('/events/event-1?') ? Promise.resolve(response({ ...eventFixture, status: 'SUCCEEDED' })) : initial(url, init))
    render(wrap(<OnecEventPage />))
    await screen.findByText('Выполнено')
    expect(screen.queryByRole('button', { name: 'Повторить обработку' })).not.toBeInTheDocument()
  })

  it('shows an event load error instead of allowing an unsafe retry', async () => {
    vi.mocked(fetch).mockResolvedValue(response({ error: 'Событие не найдено' }, false))
    render(wrap(<OnecEventPage />))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Событие не найдено'))
    expect(screen.queryByRole('button', { name: 'Повторить обработку' })).not.toBeInTheDocument()
  })
})

const stockFixture = {
  readiness: [
    { days: 30, total: 18, pilot: 9, linked: 4, ready: 3, gifts: 1,
      blockers: [{ title: 'Тестовый подарок', sku: 'gift', reason: 'Не определена маркировка', orders: 2 }],
      gains: [{ titles: ['Сыр', 'Молоко'], extraOrders: 4 }], failures: [{ reason: 'Ответ потерян', count: 1 }] },
    { days: 90, total: 45, pilot: 16, linked: 8, ready: 6, gifts: 4, blockers: [], gains: [], failures: [] },
  ],
  warehouse: 'Склад тестов', time: '2026-12-10T08:00:00Z', status: 'OK', stale: false,
  rows: [
    { title: 'Тестовое молоко', guid: 'abc', sku: 'milk', gtin: '04006381333931', marking: 'НеМаркируется',
      physical: 33, allocated: 0, estimated: 32, difference: 20, flags: ['РАСХОЖДЕНИЕ'],
      site: { id: 'a', title: 'Молоко', sku: 'sku-site', quantity: 12, reserved: 1, aged: 0, legacy: 8, trashed: 0, unexported: 0, review: 0 } },
    { title: 'Тестовый сыр', guid: 'new-guid', sku: 'cheese', gtin: null, marking: null, physical: null, allocated: 0, estimated: null,
      difference: null, flags: ['НЕТ ПРИВЯЗКИ'], first_seen: true, site: null },
  ],
  missing: [{ productId: 'b', sku: 'cocoa', title: 'Тестовое какао', orders: 2, units: 5 }],
}

describe('UNF dashboard', () => {
  it('separates legacy orders, filters stock and opens explicit mapping without saving', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response(page([]))).mockResolvedValueOnce(response(stockFixture))
    render(wrap(<OnecExchangePage />))
    fireEvent.click(screen.getByRole('tab', { name: 'Сверка склада' }))
    expect(await screen.findByText('УНФ ИП · Склад тестов')).toBeVisible()
    expect(screen.getByText(/Старые заказы.*8 шт/)).toBeVisible()
    expect(screen.getByText('+20')).toBeVisible()
    expect(screen.getByText('Не маркируется')).toBeVisible()
    expect(screen.getByText('Новый')).toBeVisible()
    expect(screen.getByText('Тестовое какао')).toBeInTheDocument()
    const search = screen.getByLabelText('Поиск по складу')
    fireEvent.change(search, { target: { value: 'SKU-SITE' } })
    expect(screen.queryByText('Тестовый сыр')).toBeNull()
    fireEvent.change(search, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /Без привязки/ }))
    expect(screen.queryByText('Тестовое молоко')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Подобрать товар сайта' }))
    expect(await screen.findByLabelText('ID товара в 1С')).toHaveValue('new-guid')
    expect(screen.getByRole('button', { name: 'Сохранить соответствие' })).toBeDisabled()
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method)).toBe(true)
  })

  it('separates overall coverage and pilot readiness, including gifts, suggested pairs and simulated failures', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response(page([]))).mockResolvedValueOnce(response(stockFixture))
    render(wrap(<OnecExchangePage />))
    fireEvent.click(screen.getByRole('tab', { name: 'Сверка склада' }))
    expect(await screen.findByText('9 из 18')).toBeVisible()
    expect(screen.getByText('4 из 9')).toBeVisible()
    expect(screen.getByText('3 из 9')).toBeVisible()
    expect(screen.getByText(/из них с подарками · 1/)).toBeVisible()
    fireEvent.click(screen.getByText(/Что мешает сборке/))
    expect(screen.getByText('Не определена маркировка')).toBeVisible()
    fireEvent.click(screen.getByText(/Какие привязки/))
    expect(screen.getByText('Сыр + Молоко')).toBeVisible()
    expect(screen.getByText('Заказов +4')).toBeVisible()
    fireEvent.click(screen.getByText(/Ошибки учебных операций/))
    expect(screen.getByText('Ответ потерян')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '90 дней' }))
    expect(screen.getByText('16 из 45')).toBeVisible()
    expect(screen.getByText('6 из 16')).toBeVisible()
    expect(screen.queryByText('Ответ потерян')).toBeNull()
    expect(screen.queryByText('Сыр + Молоко')).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('warns about stale snapshots and hides stock on Sprint Power', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response(page([]))).mockResolvedValueOnce(response({ ...stockFixture, stale: true }))
    const view = render(wrap(<OnecExchangePage />))
    fireEvent.click(screen.getByRole('tab', { name: 'Сверка склада' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('устарел')
    view.rerender(wrap(<OnecExchangePage />, 'sprint-power'))
    await screen.findByText('Заказ №123')
    expect(screen.queryByText('Сверка склада')).toBeNull()
    expect(screen.queryByText('Тестовый сыр')).toBeNull()
  })
})
