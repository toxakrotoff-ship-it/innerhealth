'use client'

import { useCallback, useEffect, useState } from 'react'
import Button from '@/components/ui/button'
import type { getYcpReadiness } from '@/services/ycp-readiness.service'

type Report = Awaited<ReturnType<typeof getYcpReadiness>>
const issues: Record<string, string> = {
  YCP_CHECKOUT_DISABLED: 'Приём заказов выключен. После настройки включите YCP для проверки в тестовом режиме кабинета',
  HTTPS_SITE_URL: 'Укажите корректный публичный HTTPS-домен витрины',
  STOREFRONT_DOMAIN: 'Для витрин нужны разные домены с правильной привязкой бренда',
  DATABASE_MIGRATIONS: 'Примените миграции YCP и корректирующих событий 1С',
  FEED_HAS_NO_OFFERS: 'В фиде нет опубликованных товаров с описанием, фото и категорией',
  FEED_HAS_NO_CHECKOUT_ELIGIBLE_OFFERS: 'Для покупки нужны товары с остатком, весом и всеми габаритами',
  FEED_UNAVAILABLE: 'Не удалось сформировать фид. Проверьте каталог и реквизиты продавца',
}

export default function YcpReadinessPage() {
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const reload = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const response = await fetch('/api/admin/ycp/readiness', { cache: 'no-store' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Не удалось выполнить проверку YCP')
      setReport(data)
    } catch (e) { setError(e instanceof Error ? e.message : 'Ошибка проверки') }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void reload() }, [reload])
  return <div className="space-y-5">
    <div className="admin-page-header"><h1>Подключение Яндекса — YCP</h1><p>Готовность обеих витрин к проверке подключения и контрольному заказу.</p></div>
    <p className="text-sm text-gray-600">Проверка ничего не включает и не отправляет заказы. Токены задаются в окружении сервера; их значения здесь не отображаются.</p>
    <Button onClick={() => void reload()} disabled={loading}>{loading ? 'Проверяем…' : 'Проверить снова'}</Button>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    <div className="grid gap-4 xl:grid-cols-2">
      {report?.storefronts.map(store => <section key={store.brandId} className="card space-y-3 p-5">
        <h2 className="text-lg font-semibold">{store.title}</h2>
        <p className={store.readyForCabinetTest ? 'font-medium text-green-800' : 'font-medium text-amber-800'}>{store.readyForCabinetTest ? 'Сервер готов к тесту в кабинете Яндекса' : 'Нужна настройка перед запуском'}</p>
        <p className="text-sm">Приём заказов: {store.enabled ? 'включён в окружении' : 'выключен'}</p>
        <p className="text-sm">Товаров в фиде: {store.offerCount}. Подходят для YCP: {store.checkoutEligibleCount}.</p>
        <p className="break-all text-sm">Фид: <a className="text-indigo-700 underline" href={store.feedUrl} target="_blank" rel="noopener noreferrer">{store.feedUrl}</a></p>
        <p className="break-all text-sm">URL для API: {store.apiUrl}</p>
        {store.issues.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm text-amber-900">{store.issues.map(issue => <li key={issue}>{issues[issue] ?? `Проверьте переменную сервера ${issue}`}</li>)}</ul>}
      </section>)}
    </div>
    <div className="card space-y-2 p-5 text-sm"><h2 className="font-semibold">Следующие шаги в Яндексе</h2><ol className="list-decimal space-y-1 pl-5">
      <li>В каждой витрине подтвердите домен и дождитесь принятия фида.</li>
      <li>Настройте в YCP оплату, доставку и реальные склады. Выпустите отдельные токены для каждой витрины.</li>
      <li>В тестовом режиме проверьте заказ, оплату, отмену, остатки и частичный выкуп на обеих витринах.</li>
      <li>Только после успешной проверки включите публичную кнопку в кабинете Яндекса.</li>
    </ol><p>Успешная локальная проверка не подтверждает настройку кабинета, оплату, кассу или договор перевозчика.</p></div>
  </div>
}
