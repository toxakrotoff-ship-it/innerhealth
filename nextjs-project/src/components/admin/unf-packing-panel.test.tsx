import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { AdminBrandProvider } from '@/app/admin/context/admin-brand'
import type { UnfPacking } from '@/lib/unf-types'
import { PackingDetail } from '@/app/packing/packing-detail'
import { UnfPackingPanel } from './unf-packing-panel'

vi.mock('./unf-camera', () => ({
  UnfCamera: ({ onCode }: { onCode: (value: string) => void }) =>
    <button onClick={() => onCode('camera-input')}>Считать с камеры</button>,
}))

const order = { id: 'order/1', brand: 'inner', status: 'paid' } as const
const empty: UnfPacking = {
  orderNumber: 42, version: 0, stage: 'open', history: [], finished: false, canFinish: false, canSell: false, stale: false,
  items: [{ id: 'line', mode: 'review', isGift: false, picked: 0, returned: 0, title: 'Молоко', sku: 'SKU', quantity: 1, gtin: '04006381333931', marking: 'НеМаркируется', issue: null, scans: [] }],
}
const scan = { id: 'scan', tail: '7890', result: 'success', returned: false } as const
const scanned: UnfPacking = { ...empty, version: 1, canFinish: true, items: [{ ...empty.items[0], picked: 1, scans: [scan] }] }
const packed: UnfPacking = { ...scanned, version: 2, stage: 'packed', finished: true, canFinish: false, canSell: true }
const ordinary: UnfPacking['items'][number] = { ...empty.items[0], id: 'gift', title: 'Печенье', isGift: true, mode: 'ordinary' }
const submitCode = async (code: string) => {
  const input = await screen.findByLabelText('Код Data Matrix') as HTMLInputElement
  fireEvent.change(input, { target: { value: code } })
  fireEvent.submit(input.form!)
}
const me = { id: 'me', name: 'Сотрудник' }
const switches = { checking: true, fiscal: true, onec: true, packing: true, alerts: false }
const respond = (value: object, status = 200) => new Response(JSON.stringify({ owner: me, switches, ...value }), { status })
const endpoint = '/api/packing/order%2F1'
const lastBody = () => JSON.parse(vi.mocked(fetch).mock.calls.at(-1)![1]?.body as string)
const open = () => render(<PackingDetail id={order.id} queue={{ me, admin: false, staff: [me] }} onDenied={vi.fn()} alertError={vi.fn()} />)

beforeEach(() => { vi.stubGlobal('fetch', vi.fn()) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('Тестовая сборка УНФ', () => {
  it('does not offer packing for other storefronts, trash, YCP or unpaid orders', () => {
    for (const other of [{ brand: 'sprint-power' as const }, { status: 'pending' }, { deletedAt: '2026-01-01' }, { ycpCheckout: {} }]) {
      const view = render(<UnfPackingPanel order={{ ...order, ...other }} />)
      expect(view.container).toBeEmptyDOMElement()
      view.unmount()
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps the GS separator, lets the server check duplicates and clears the input after errors', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(empty)).mockResolvedValueOnce(respond({ error: 'Дубликат кода' }, 409))
    open()
    const input = await screen.findByLabelText('Код Data Matrix') as HTMLInputElement
    expect(screen.getByText(/не настроена/)).toBeInTheDocument()
    expect(screen.getByText('Завершить тестовую сборку')).toBeDisabled()
    fireEvent.change(input, { target: { value: 'serialtail' } })
    input.setSelectionRange(6, 6)
    fireEvent.keyDown(input, { ctrlKey: true, code: 'BracketRight' })
    fireEvent.submit(input.form!)
    expect(input.value).toBe('')
    expect(await screen.findByText('Дубликат кода')).toBeInTheDocument()
    expect(lastBody()).toEqual({ action: 'scan', version: 0, scenario: 'success', itemId: 'line', code: 'serial\u001dtail' })
    expect(screen.getByText('Завершить тестовую сборку')).toBeDisabled()
  })

  it('closes the camera on scan, finishes, reopens and removes a scan using only the packing endpoint', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(empty)).mockResolvedValueOnce(respond(scanned))
      .mockResolvedValueOnce(respond(packed))
      .mockResolvedValueOnce(respond({ ...scanned, version: 3 })).mockResolvedValueOnce(respond({ ...empty, version: 4 }))
    open()
    fireEvent.click(await screen.findByText('Камера'))
    fireEvent.click(screen.getByText('Считать с камеры'))
    expect(await screen.findByText(/…7890/)).toBeInTheDocument()
    expect(screen.queryByText('Считать с камеры')).toBeNull()
    expect(lastBody()).toEqual({ action: 'scan', version: 0, scenario: 'success', itemId: 'line', code: 'camera-input' })
    fireEvent.click(screen.getByText('Завершить тестовую сборку'))
    const reopen = await screen.findByText('Открыть для исправления')
    expect(lastBody()).toEqual({ action: 'finish', version: 1 })
    expect(screen.queryByText('Снять код')).toBeNull()
    fireEvent.click(reopen)
    const remove = await screen.findByText('Снять код')
    expect(lastBody()).toEqual({ action: 'reopen', version: 2 })
    fireEvent.click(remove)
    await screen.findByText('Код снят')
    expect(lastBody()).toEqual({ action: 'remove', version: 3, scanId: 'scan' })
    expect(vi.mocked(fetch).mock.calls.every(([url]) => url === endpoint)).toBe(true)
  })

  it('links to the single owner-checked route only on the current storefront', () => {
    const view = render(<AdminBrandProvider value="inner"><UnfPackingPanel order={order} /></AdminBrandProvider>)
    expect(screen.getByText('Открыть учебную сборку')).toHaveAttribute('href', '/packing?order=order%2F1')
    view.rerender(<AdminBrandProvider value="sprint-power"><UnfPackingPanel order={order} /></AdminBrandProvider>)
    expect(view.container).toBeEmptyDOMElement()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps stale and unlinked products blocked', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond({ ...empty, stale: true }))
      .mockResolvedValueOnce(respond({ ...empty, items: [{ ...empty.items[0], issue: 'Нет связи с 1С' }] }))
    open()
    await screen.findByText(/Данные УНФ устарели/)
    expect(screen.queryByText('Камера')).toBeNull()
    fireEvent.click(screen.getByText('Обновить сборку'))
    await screen.findByText('Нет связи с 1С')
    expect(screen.queryByLabelText('Код Data Matrix')).toBeNull()
    expect(screen.getByText('Завершить тестовую сборку')).toBeDisabled()
  })
  it('requires an explicit decision for an ordinary gift and counts individual units separately from codes', async () => {
    const mixed = { ...scanned, canFinish: false, items: [scanned.items[0], ordinary] }
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond({ ...mixed, items: [scanned.items[0], { ...ordinary, mode: 'review' }] }))
      .mockResolvedValueOnce(respond({ ...mixed, version: 2 }))
      .mockResolvedValueOnce(respond({ ...mixed, version: 3, canFinish: true, items: [scanned.items[0], { ...ordinary, picked: 1 }] }))
      .mockResolvedValueOnce(respond({ ...mixed, version: 4, items: [scanned.items[0], { ...ordinary, mode: 'review' }] }))
    open()
    expect(await screen.findByText('Подарок')).toBeInTheDocument()
    expect(screen.getByText('Строк на проверке').nextElementSibling).toHaveTextContent('1')
    fireEvent.click(screen.getByText('Обычный товар'))
    const add = await screen.findByLabelText('Добавить штуку · Печенье')
    expect(lastBody()).toEqual({ action: 'ordinary', version: 1, itemId: 'gift', enabled: true })
    fireEvent.click(add)
    await screen.findByText('Количество сохранено')
    expect(lastBody()).toEqual({ action: 'pick', version: 2, itemId: 'gift', quantity: 1 })
    expect(screen.getByText('Собрано, шт.').nextElementSibling).toHaveTextContent('2 из 2')
    expect(screen.getByText('Коды подтверждены').nextElementSibling).toHaveTextContent('1 из 1')
    expect(screen.getByText('Завершить тестовую сборку')).toBeEnabled()
    vi.spyOn(window, 'confirm').mockReturnValueOnce(true)
    fireEvent.click(screen.getByText('Вернуть к сканированию'))
    await screen.findByText('Можно сканировать')
    expect(lastBody()).toEqual({ action: 'ordinary', version: 3, itemId: 'gift', enabled: false })
  })

  it('does not offer an ordinary override for blocked items or a line with a scan', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond({ ...scanned, canFinish: false,
      items: [scanned.items[0], { ...ordinary, mode: 'blocked', issue: 'Нет GTIN' }] }))
    open()
    await screen.findByText('Нет GTIN')
    expect(screen.queryByText('Обычный товар')).toBeNull()
    expect(screen.queryByLabelText('Код Data Matrix')).toBeNull()
    expect(screen.getByText('Завершить тестовую сборку')).toBeDisabled()
  })

  it.each([
    ['offline', 'Повторить проверку', 'retry'],
    ['timeout', 'Сверить результат', 'reconcile'],
  ])('handles %s without sending the original code again', async (scenario, button, action) => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(empty))
      .mockResolvedValueOnce(respond({ ...scanned, canFinish: false,
        items: [{ ...scanned.items[0], scans: [{ ...scan, result: scenario }] }] }))
      .mockResolvedValueOnce(respond({ ...scanned, version: 2 }))
    open()
    fireEvent.change(await screen.findByLabelText('Учебный ответ при проверке кода'), { target: { value: scenario } })
    await submitCode('unique-code')
    const retry = await screen.findByText(button)
    expect(lastBody()).toEqual({ action: 'scan', code: 'unique-code', itemId: 'line', scenario, version: 0 })
    expect(screen.getByText('Завершить тестовую сборку')).toBeDisabled()
    if (scenario === 'timeout') {
      expect(screen.getByText('Отменить тестовую сборку')).toBeDisabled()
      expect(screen.queryByText('Снять код')).toBeNull()
      expect(screen.queryByText('Заменить код')).toBeNull()
    }
    fireEvent.click(retry)
    await screen.findByText('Проверка пройдена')
    expect(lastBody()).toEqual({ action, scanId: 'scan', version: 1 })
    expect(screen.getByText('Завершить тестовую сборку')).toBeEnabled()
  })

  it.each(['invalid', 'sold'])('can replace a %s code atomically, keeping the old scan when validation fails', async result => {
    vi.mocked(fetch).mockResolvedValueOnce(respond({ ...scanned, canFinish: false,
      items: [{ ...scanned.items[0], scans: [{ ...scan, result }] }] }))
      .mockResolvedValueOnce(respond({ error: 'Другой GTIN' }, 409))
      .mockResolvedValueOnce(respond({ ...scanned, version: 2, items: [{ ...scanned.items[0], scans: [{ ...scan, id: 'new', tail: '5678' }] }] }))
    open()
    fireEvent.click(await screen.findByText('Заменить код'))
    await submitCode('invalid')
    await screen.findByText('Другой GTIN')
    expect(screen.getByText('№1 · …7890')).toBeInTheDocument()
    expect(screen.getByLabelText('Код Data Matrix')).toHaveValue('')
    await submitCode('fresh-code')
    await screen.findByText('№1 · …5678')
    expect(lastBody()).toEqual({ action: 'replace', scanId: 'scan', version: 1, code: 'fresh-code', scenario: 'success' })
    expect(screen.queryByText('№1 · …7890')).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('requires an explicit reload on version conflict and guides a packed order with changed contents', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(packed))
      .mockResolvedValueOnce(respond({ error: 'Сборка изменилась. Обновите её перед повтором' }, 409))
      .mockResolvedValueOnce(respond({ ...packed, canSell: false, version: 9 }))
      .mockResolvedValueOnce(respond({ ...scanned, version: 10 }))
    open()
    fireEvent.click(await screen.findByText('Имитировать продажу'))
    await screen.findByText(/Сборка изменилась/)
    expect(lastBody()).toEqual({ action: 'sell', scenario: 'success', version: 2 })
    expect(fetch).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByText('Обновить сборку'))
    await screen.findByText(/Проверьте состав заказа/)
    expect(screen.getByText('Имитировать продажу')).toBeDisabled()
    fireEvent.click(screen.getByText('Открыть для исправления'))
    await screen.findByText('Сборка снова открыта')
    expect(lastBody()).toEqual({ action: 'reopen', version: 9 })
  })

  it('requires confirmation to cancel a packed simulation and hides actions after cancellation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.mocked(fetch).mockResolvedValueOnce(respond(packed)).mockResolvedValueOnce(respond({ ...packed, stage: 'cancelled', version: 3, canSell: false }))
    open()
    const cancel = await screen.findByText('Отменить тестовую сборку')
    fireEvent.click(cancel)
    expect(fetch).toHaveBeenCalledTimes(1)
    fireEvent.click(cancel)
    await screen.findByText('Тестовая сборка отменена')
    expect(lastBody()).toEqual({ action: 'cancel', version: 2 })
    expect(screen.queryByText('Имитировать продажу')).toBeNull()
    expect(screen.queryByText('Отменить тестовую сборку')).toBeNull()
  })

  it('retries an offline sale but only allows reconciliation after a timeout, then handles both return types', async () => {
    const mixed = { ...packed, items: [packed.items[0], { ...ordinary, picked: 1 }] }
    const sold = { ...mixed, stage: 'sold', version: 5, canSell: false }
    const returned = { ...packed.items[0], scans: [{ ...scan, returned: true }], returned: 1 }
    vi.mocked(fetch).mockResolvedValueOnce(respond(mixed))
      .mockResolvedValueOnce(respond({ ...mixed, version: 3 }))
      .mockResolvedValueOnce(respond({ ...mixed, version: 4, stage: 'pending', canSell: false }))
      .mockResolvedValueOnce(respond(sold))
      .mockResolvedValueOnce(respond({ ...sold, stage: 'partial', version: 6, items: [returned, sold.items[1]] }))
      .mockResolvedValueOnce(respond({ ...sold, stage: 'returned', version: 7, items: [returned, { ...sold.items[1], returned: 1 }] }))
    open()
    const scenario = await screen.findByLabelText('Учебный ответ при продаже')
    fireEvent.change(scenario, { target: { value: 'offline' } })
    fireEvent.click(screen.getByText('Имитировать продажу'))
    await screen.findByText(/Повторите учебную продажу/)
    expect(lastBody()).toEqual({ action: 'sell', scenario: 'offline', version: 2 })
    fireEvent.change(scenario, { target: { value: 'timeout' } })
    fireEvent.click(screen.getByText('Имитировать продажу'))
    const resolve = await screen.findByText('Сверить результат продажи')
    expect(lastBody()).toEqual({ action: 'sell', scenario: 'timeout', version: 3 })
    expect(screen.queryByText('Имитировать продажу')).toBeNull()
    expect(screen.queryByText('Отменить тестовую сборку')).toBeNull()
    expect(screen.queryByText('Вернуть упаковку')).toBeNull()
    fireEvent.click(resolve)
    const back = await screen.findByText('Вернуть упаковку')
    expect(lastBody()).toEqual({ action: 'resolve', version: 4 })
    fireEvent.click(back)
    await screen.findByText(/Частичный возврат/)
    expect(lastBody()).toEqual({ action: 'return', itemId: 'line', scanId: 'scan', version: 5 })
    expect(screen.queryByText('Вернуть упаковку')).toBeNull()
    fireEvent.click(screen.getByText('Вернуть 1 шт.'))
    await screen.findByText(/Всё возвращено/)
    expect(lastBody()).toEqual({ action: 'return', itemId: 'gift', version: 6 })
    expect(screen.queryByText('Вернуть 1 шт.')).toBeNull()
    expect(vi.mocked(fetch).mock.calls.every(([url]) => url === endpoint)).toBe(true)
  })

  it('scopes history to the unique scan even when visible tails coincide', async () => {
    const event = { version: 1, time: '2026-01-01T12:00:00Z', label: 'Первая проверка', itemId: 'line', scanId: 'scan', tail: '7890', operationId: null }
    vi.mocked(fetch).mockResolvedValueOnce(respond({ ...scanned, version: 2, history: [event,
      { ...event, version: 2, label: 'Старый код', scanId: 'removed' }] }))
    open()
    const summary = await screen.findByText('История упаковки · 1')
    fireEvent.click(summary)
    expect(summary.parentElement).toHaveTextContent('Первая проверка')
    expect(summary.parentElement).not.toHaveTextContent('Старый код')
    expect(screen.getByText('История сборки · 2')).toBeInTheDocument()
  })
})
