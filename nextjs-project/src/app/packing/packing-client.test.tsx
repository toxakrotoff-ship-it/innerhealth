import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { UnfStockPanel } from '@/app/admin/integrations/onec/unf-stock-panel'
import type { WorkDetail, WorkQueue } from '@/lib/unf-work'
import { PackingClient } from './packing-client'

vi.mock('next-auth/react', () => ({ signOut: vi.fn() }))
const me = { id: 'me', name: 'Сборщик' }
const other = { id: 'two', name: 'Коллега' }
const product = { id: 'p', title: 'Молоко', gtin: '04006381333931', sku: 'sku' }
const switches = { onec: true, packing: true, checking: true, fiscal: true, alerts: false }
const row = {
  id: 'ord', orderNumber: 82, owner: null, problem: null, picked: 0, total: 1,
  products: [product], practice: false, status: 'waiting', createdAt: '2026-09-01T10:10:00Z',
} as const
const queue: WorkQueue = { me, admin: false, switches, staff: [me, other], products: [product], rows: [
  { ...row, products: [product] }, { ...row, id: 'other', products: [], orderNumber: 11 },
] }
const detail: WorkDetail = { orderNumber: 82, owner: null, practice: false, switches, problem: null,
  stage: 'open', canFinish: false, canSell: false, history: [], stale: false, version: 7, finished: false,
  items: [{ ...product, issue: null, mode: 'marked', quantity: 1, picked: 0, returned: 0, marking: 'Молоко', isGift: false, scans: [] }],
}
const mine = { ...detail, owner: me, version: 8 }
const reply = (data: object, status = 200) => new Response(JSON.stringify(data), { status })
const body = () => JSON.parse(vi.mocked(fetch).mock.calls.at(-1)![1]?.body as string)
const submit = (label: string, code: string) => {
  const input = screen.getByLabelText(label) as HTMLInputElement
  fireEvent.change(input, { target: { value: code } })
  fireEvent.submit(input.form!)
  expect(input.value).toBe('')
}

beforeEach(() => {
  window.history.replaceState(null, '', '/packing')
  vi.stubGlobal('fetch', vi.fn())
  vi.stubGlobal('scrollTo', vi.fn())
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('filters locally by GTIN, Data Matrix and order number without retaining the scanned serial', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(reply(queue))
  render(<PackingClient />)
  await screen.findByText('№11')
  for (const code of ['4006381333931', '010400638133393121secret', ']d2\u001d010400638133393121secret', '№82']) {
    submit('Поиск по номеру или штрихкоду', code)
    expect(screen.queryByText('№11')).toBeNull()
    expect(screen.getByText('Молоко')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('secret')
    fireEvent.click(screen.getByText('Сбросить поиск'))
  }
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('requires a claim before scanning and blocks completion until a line problem is resolved, then transfers', async () => {
  window.history.replaceState(null, '', '/packing?order=ord')
  vi.mocked(fetch).mockResolvedValueOnce(reply(queue)).mockResolvedValueOnce(reply(detail))
    .mockResolvedValueOnce(reply(mine)).mockResolvedValueOnce(reply({ ...mine, canFinish: true, version: 9,
      problem: { kind: 'unreadable', itemId: 'p' } })).mockResolvedValueOnce(reply({ ...mine, version: 10 }))
    .mockResolvedValueOnce(reply({ ...mine, owner: other, version: 11 }))
  render(<PackingClient />)
  const claim = await screen.findByText('Взять в работу')
  expect(screen.queryByLabelText('Код Data Matrix')).toBeNull()
  fireEvent.click(claim)
  await screen.findByLabelText('Код Data Matrix')
  expect(body()).toEqual({ action: 'claim', version: 7 })
  fireEvent.click(screen.getByText('Повреждение или нечитаемый код'))
  fireEvent.change(screen.getByLabelText('Проблемная позиция'), { target: { value: 'p' } })
  fireEvent.change(screen.getByLabelText('Вид проблемы'), { target: { value: 'unreadable' } })
  fireEvent.click(screen.getByText('Отметить проблему'))
  const fix = await screen.findByText('Проблема решена')
  expect(body()).toEqual({ action: 'problem', kind: 'unreadable', itemId: 'p', version: 8 })
  expect(screen.getByText('Завершить тестовую сборку')).toBeDisabled()
  fireEvent.click(fix)
  await screen.findByText('Повреждение или нечитаемый код')
  expect(body()).toEqual({ action: 'fix', version: 9 })
  fireEvent.change(screen.getByLabelText('Передать сотруднику'), { target: { value: 'two' } })
  fireEvent.click(screen.getByText('Передать'))
  await screen.findByText('В работе · Коллега')
  expect(body()).toEqual({ action: 'transfer', userId: 'two', version: 10 })
  expect(screen.queryByLabelText('Код Data Matrix')).toBeNull()
  expect(screen.queryByText('Освободить сборку')).toBeNull()
})

it('creates a separate practice order with repeated IDs and no buyer information', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(reply(queue)).mockResolvedValueOnce(reply({ id: 'training' }))
    .mockResolvedValueOnce(reply({ ...detail, practice: true }))
  render(<PackingClient />)
  fireEvent.click(await screen.findByText('Тренировки'))
  fireEvent.click(screen.getByText('Создать тренировку без покупателя'))
  for (let i = 0; i < 2; i++) fireEvent.change(screen.getByLabelText('Добавить товар'), { target: { value: product.id } })
  fireEvent.click(screen.getByText('Начать тренировку · 2 из 5'))
  await screen.findByText('Тренировка №82')
  expect(vi.mocked(fetch).mock.calls[1]).toMatchObject(['/api/packing', { method: 'POST', body: '{"productIds":["p","p"]}' }])
  expect(vi.mocked(fetch).mock.calls[2][0]).toBe('/api/packing/training')
})

it.each([401, 403])('hides even loaded journal events on access loss (%i)', async status => {
  vi.mocked(fetch).mockResolvedValueOnce(reply(queue)).mockResolvedValueOnce(reply({ events: [
    { ...product, actor: other.name, title: 'Проба', tail: 'abcd', time: row.createdAt, orderNumber: 42, label: 'Проверено' },
  ] })).mockResolvedValueOnce(reply({ error: 'Доступ закрыт' }, status))
  render(<PackingClient />)
  fireEvent.click(await screen.findByText('Журнал'))
  submit('Код упаковки', 'unmasked')
  await screen.findByText(/Проверено/)
  expect(body()).toEqual({ code: 'unmasked' })
  expect(vi.mocked(fetch).mock.calls.at(-1)?.[0]).toBe('/api/packing/history')
  expect(document.body.textContent).not.toContain('unmasked')
  fireEvent(document, new Event('visibilitychange'))
  await screen.findByText('Доступ к сборке закрыт')
  expect(document.body.textContent).not.toMatch(/Проверено|Сборщик|Коллега|abcd/)
})

it('keeps controls reachable when stock is disabled and requires confirmation to enable real messages', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  const settings = { ...switches, onec: false, notices: [] }
  vi.mocked(fetch).mockResolvedValueOnce(reply({ error: 'Приостановлено' }, 503)).mockResolvedValueOnce(reply(settings))
    .mockResolvedValue(reply({ ...settings, alerts: true }))
  render(<UnfStockPanel openProducts={vi.fn()} />)
  await screen.findByText('Приостановлено')
  fireEvent.click(screen.getByText(/Настройки сборки и уведомлений/))
  const alerts = await screen.findByLabelText('Telegram и MAX')
  fireEvent.click(alerts)
  expect(fetch).toHaveBeenCalledTimes(2)
  fireEvent.click(alerts)
  await waitFor(() => expect(vi.mocked(fetch).mock.calls[2]).toMatchObject(['/api/admin/integrations/onec/control?brand=inner',
    { method: 'POST', body: '{"alerts":true}' }]))
  expect(confirm).toHaveBeenCalledTimes(2)
})

it('allows disabling error feedback and hides the order on a rejected release', async () => {
  const vibrate = vi.fn()
  vi.stubGlobal('navigator', { vibrate })
  window.history.replaceState(null, '', '/packing?order=ord')
  vi.mocked(fetch).mockResolvedValueOnce(reply(queue)).mockResolvedValueOnce(reply(mine))
    .mockResolvedValueOnce(reply({ error: 'Ошибка сканирования' }, 409))
    .mockResolvedValueOnce(reply({ error: 'Неверная упаковка' }, 409))
    .mockResolvedValueOnce(reply({ error: 'Нет доступа' }, 403))
  render(<PackingClient />)
  await screen.findByLabelText('Код Data Matrix')
  submit('Код Data Matrix', 'bad-code')
  await screen.findByText('Ошибка сканирования')
  expect(vibrate).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText(/Звук и вибрация/))
  submit('Код Data Matrix', 'another')
  await screen.findByText('Неверная упаковка')
  expect(vibrate).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText('Освободить сборку'))
  await screen.findByText('Доступ к сборке закрыт')
  expect(body()).toEqual({ action: 'release', version: 8 })
  expect(window.location.search).toBe('')
  expect(screen.queryByText('Молоко')).toBeNull()
})
