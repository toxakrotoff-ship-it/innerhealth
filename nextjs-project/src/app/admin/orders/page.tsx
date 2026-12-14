'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { formatOrderLabel } from '@/lib/order-label';
import { matchesOrderSearch, matchesDeliveryFilter, type AdminDeliveryFilter, type AdminOzonShipmentSummary } from '@/lib/admin-order-navigation';
import { OrderIdentifiers } from '@/components/admin/order-identifiers';
import { getOrderStatusPresentation } from '@/lib/order-status-presentation';
import { OzonShipmentPanel } from '@/components/admin/ozon-shipment-panel';
import { YcpOrderPanel } from '@/components/admin/ycp-order-panel';
import { UnfPackingPanel } from '@/components/admin/unf-packing-panel';
import type { BrandId } from '@/lib/brand/brand';
import type { AdminYcpSummary } from '@/lib/admin-order-navigation';
import type { PromoOrderTotalsResult } from '@/lib/promo-order-totals';
import {
  OrderFinancialBreakdownPanel,
  OrderFinancialCompactSummary,
} from '@/components/admin/order-financial-breakdown';

interface OrderProduct {
  id: string;
  title: string;
  price: number;
  photo: string | null;
}

interface OrderItem {
  id: string;
  productId: string;
  quantity: number;
  price: number;
  product: OrderProduct;
}

interface ShippingInfoSummary {
  fullName: string;
  phoneMasked: string;
  phoneRaw: string;
  city: string;
  addressShort: string;
  deliveryMethod?: string | null;
}

interface PromoCodeInfo {
  code: string;
  discountType: string;
  discountValue: number;
}

interface Order {
  brand: BrandId;
  ozonShipment?: AdminOzonShipmentSummary | null;
  ycpCheckout?: AdminYcpSummary | null;
  id: string;
  orderNumber?: number | null;
  userId: string | null;
  total: number;
  status: string;
  createdAt: string;
  promoCodeId?: string | null;
  items?: OrderItem[];
  shippingInfo: ShippingInfoSummary | null;
  promoCode: PromoCodeInfo | null;
  financials: PromoOrderTotalsResult;
  yookassaPaymentId?: string | null;
  cdekOrderUuid?: string | null;
  cdekTrackNumber?: string | null;
  cdekOrderError?: string | null;
  deletedAt?: string | null;
}

interface AdminOrderDetailResponse extends Order {
  items: OrderItem[];
}

function formatDate(dateString: string): string {
  return new Date(dateString).toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getOrderDisplayLabel(order: Pick<Order, 'id' | 'orderNumber'>): string {
  return formatOrderLabel({ orderId: order.id, orderNumber: order.orderNumber });
}

export default function AdminOrdersPage() {
  const router = useRouter();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [popupOrder, setPopupOrder] = useState<Order | null>(null);
  const [popupOrderDetail, setPopupOrderDetail] = useState<AdminOrderDetailResponse | null>(null);
  const [popupLoading, setPopupLoading] = useState(false);
  const [popupError, setPopupError] = useState<string | null>(null);
  // Позволяет открыть список сразу отфильтрованным по номеру заказа — используется
  // для deep-link из карточки checkout-сессии («Незавершённые оформления»).
  const searchParams = useSearchParams();
  const [searchTerm, setSearchTerm] = useState(() => searchParams.get('search') ?? '');
  const [cdekLoadingId, setCdekLoadingId] = useState<string | null>(null);
  const [yookassaLoadingId, setYookassaLoadingId] = useState<string | null>(null);
  const [yookassaBulkLoading, setYookassaBulkLoading] = useState(false);
  const [yookassaBulkDays, setYookassaBulkDays] = useState(7);
  const [mode, setMode] = useState<'active' | 'trash'>('active');
  const [deliveryFilter, setDeliveryFilter] = useState<AdminDeliveryFilter>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'payment_review'>('all');
  const [trashActionLoading, setTrashActionLoading] = useState<string | null>(null);
  const [cleanupLoading, setCleanupLoading] = useState(false);

  const handleOzonShipmentChange = useCallback((orderId: string, shipment: AdminOzonShipmentSummary) => {
    setOrders(previous => previous.map(order => order.id === orderId ? { ...order, ozonShipment: shipment } : order));
    setPopupOrder(previous => previous?.id === orderId ? { ...previous, ozonShipment: shipment } : previous);
    setPopupOrderDetail(previous => previous?.id === orderId ? { ...previous, ozonShipment: shipment } : previous);
  }, []);

  useEffect(() => {
    fetchOrders(mode);
  }, [mode]);

  useEffect(() => {
    if (!popupOrder) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setPopupOrder(null);
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [popupOrder]);

  async function fetchOrders(currentMode: 'active' | 'trash') {
    try {
      setLoading(true);
      const params = new URLSearchParams();
      params.set('mode', currentMode);
      const res = await fetch(`/api/admin/orders?${params.toString()}`);
      if (res.status === 401 || res.status === 403) {
        router.replace('/login');
        return;
      }
      if (!res.ok) throw new Error('Не удалось загрузить заказы');
      const data = await res.json();
      setOrders(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка');
    } finally {
      setLoading(false);
    }
  }

  async function handleMoveToTrash(orderId: string) {
    if (!window.confirm('Отправить заказ в корзину? Он исчезнет из CRM и статистики, но его можно будет восстановить в течение недели.')) {
      return;
    }
    setTrashActionLoading(orderId);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/trash`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        alert(data.error ?? 'Не удалось отправить заказ в корзину');
        return;
      }
      setOrders((prev) => prev.filter((o) => o.id !== orderId));
    } catch {
      alert('Ошибка запроса');
    } finally {
      setTrashActionLoading(null);
    }
  }

  async function handleRestore(orderId: string) {
    setTrashActionLoading(orderId);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/restore`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        alert(data.error ?? 'Не удалось восстановить заказ');
        return;
      }
      setOrders((prev) => prev.filter((o) => o.id !== orderId));
    } catch {
      alert('Ошибка запроса');
    } finally {
      setTrashActionLoading(null);
    }
  }

  async function handleCleanupTrash() {
    if (!window.confirm('Очистить корзину окончательно? Заказы, удалённые более недели назад, будут удалены без возможности восстановления.')) {
      return;
    }
    setCleanupLoading(true);
    try {
      const res = await fetch('/api/admin/orders/trash/cleanup', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        alert(data.error ?? 'Не удалось очистить корзину заказов');
        return;
      }
      // Обновим список корзины
      await fetchOrders('trash');
    } catch {
      alert('Ошибка запроса');
    } finally {
      setCleanupLoading(false);
    }
  }

  async function handleCreateCdekShipment(orderId: string, force = false) {
    if (
      force &&
      !window.confirm(
        'Пересоздать отгрузку СДЭК? Текущий UUID останется в истории СДЭК, а система попробует создать новую отгрузку.'
      )
    ) {
      return;
    }
    setCdekLoadingId(orderId);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/cdek-shipment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(force ? { force: true } : {}),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setOrders((prev) =>
          prev.map((o) =>
            o.id === orderId
              ? {
                  ...o,
                  cdekOrderUuid: data.uuid ?? o.cdekOrderUuid,
                  cdekTrackNumber: data.trackNumber ?? o.cdekTrackNumber,
                  cdekOrderError: null,
                }
              : o
          )
        );
      } else {
        setOrders((prev) =>
          prev.map((o) =>
            o.id === orderId ? { ...o, cdekOrderError: data.error ?? 'Ошибка СДЭК' } : o
          )
        );
        alert(data.error ?? 'Не удалось создать отгрузку СДЭК');
      }
    } catch {
      alert('Ошибка запроса');
    } finally {
      setCdekLoadingId(null);
    }
  }

  async function handleSyncYookassaPayment(orderId: string) {
    setYookassaLoadingId(orderId);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/yookassa-sync`, { method: 'POST' });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        orderStatus?: string;
        paymentStatus?: string;
        updated?: boolean;
      };

      if (!res.ok || !data.ok) {
        alert(data.error ?? 'Не удалось синхронизировать оплату ЮKassa');
        return;
      }

      if (data.orderStatus) {
        setOrders((prev) =>
          prev.map((o) => (o.id === orderId ? { ...o, status: data.orderStatus ?? o.status } : o))
        );
      }

      if (data.updated) {
        alert(`Статус заказа обновлён (${data.paymentStatus ?? 'ЮKassa'}).`);
      } else {
        alert(`Статус платежа: ${data.paymentStatus ?? 'неизвестно'}. Обновление не требуется.`);
      }
    } catch {
      alert('Ошибка запроса');
    } finally {
      setYookassaLoadingId(null);
    }
  }

  async function handleBulkSyncYookassaPending() {
    if (
      !window.confirm(
        `Синхронизировать pending-заказы по ЮKassa за последние ${yookassaBulkDays} дней?`
      )
    ) {
      return;
    }

    setYookassaBulkLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('days', String(yookassaBulkDays));
      params.set('take', '50');
      const res = await fetch(`/api/admin/orders/yookassa-sync-bulk?${params.toString()}`, {
        method: 'POST',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        scanned?: number;
        updated?: number;
        updatedToPaid?: number;
        updatedToCanceled?: number;
        errors?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        alert(data.error ?? 'Не удалось синхронизировать pending-заказы');
        return;
      }

      alert(
        `ЮKassa sync: проверено ${data.scanned ?? 0}, обновлено ${data.updated ?? 0} (paid: ${
          data.updatedToPaid ?? 0
        }, canceled: ${data.updatedToCanceled ?? 0}), ошибок: ${data.errors ?? 0}.`
      );

      await fetchOrders(mode);
    } catch {
      alert('Ошибка запроса');
    } finally {
      setYookassaBulkLoading(false);
    }
  }

  async function handleOpenOrderPopup(order: Order) {
    setPopupOrder(order);
    setPopupOrderDetail(null);
    setPopupError(null);
    setPopupLoading(true);
    try {
      const res = await fetch(`/api/admin/orders/${order.id}`);
      const data = await res.json();
      if (!res.ok) {
        setPopupError(data.error ?? 'Не удалось загрузить детали заказа');
        return;
      }
      setPopupOrderDetail(data as AdminOrderDetailResponse);
    } catch {
      setPopupError('Ошибка запроса');
    } finally {
      setPopupLoading(false);
    }
  }

  const filteredOrders = orders.filter((order) => matchesOrderSearch(order, searchTerm) && matchesDeliveryFilter(order, deliveryFilter)
    && (statusFilter === 'all' || order.status === statusFilter));

  const getCdekTrackingLink = (trackNumber?: string | null) =>
    trackNumber
      ? `https://www.cdek.ru/ru/tracking?order_id=${encodeURIComponent(trackNumber)}`
      : null;

  if (loading) {
    return (
      <div className="admin-container">
        <div className="admin-content">
          <p className="text-gray-500">Загрузка заказов...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="admin-container">
        <div className="admin-content">
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-800">{error}</div>
        </div>
      </div>
    );
  }

  const orderDetailBlock = (order: Order) => (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] text-sm">
      <div className="min-w-0">
        <OrderFinancialBreakdownPanel financials={order.financials} title="Сумма заказа" />
        <div className="mt-4 rounded-xl border border-gray-200 bg-white p-4">
          <h3 className="text-sm font-semibold text-gray-700 mb-2">Состав заказа</h3>
          <p className="text-gray-500">
            Детали состава доступны в{' '}
            <button
              type="button"
              onClick={() => void handleOpenOrderPopup(order)}
              className="font-medium text-indigo-600 hover:text-indigo-800 hover:underline"
            >
              карточке заказа
            </button>
            {' '}в попапе.
          </p>
        </div>
        {!popupOrder && mode === 'active' && <UnfPackingPanel order={order} />}
      </div>
      <div className="rounded-xl border border-gray-200 bg-white p-4">
        <h3 className="text-sm font-semibold text-gray-700 mb-2">
          {order.shippingInfo?.deliveryMethod === 'pickup' ? 'Самовывоз' : 'Доставка'}
        </h3>
        {order.shippingInfo ? (
          <div className="text-gray-600 space-y-1">
            <p><strong>{order.shippingInfo.fullName}</strong></p>
            <p>{order.shippingInfo.phoneMasked}</p>
            <p>{order.shippingInfo.city}</p>
            <p>{order.shippingInfo.addressShort}</p>
          </div>
        ) : (
          <p className="text-gray-400">
            {order.shippingInfo?.deliveryMethod === 'pickup'
              ? 'Информация о самовывозе не указана'
              : 'Адрес доставки не указан'}
          </p>
        )}
        {order.shippingInfo?.deliveryMethod === 'ozon_pvz' ? <OzonShipmentPanel orderId={order.id} paid={order.status === 'paid'} onShipmentChange={handleOzonShipmentChange} /> : null}
        {order.ycpCheckout && <YcpOrderPanel orderId={order.id} />}
        {(order.shippingInfo?.deliveryMethod === 'cdek_pvz' || order.shippingInfo?.deliveryMethod === 'cdek_door') && (
          <div className="mt-4 pt-3 border-t border-gray-200">
            <h3 className="text-sm font-semibold text-gray-700 mb-2">СДЭК</h3>
            {order.cdekOrderError ? (
              <>
                <p className="text-amber-700 mb-2">{order.cdekOrderError}</p>
                {order.cdekOrderUuid ? (
                  <p className="mt-1 text-xs text-gray-500">
                    Невалидный UUID: <span className="font-mono">{order.cdekOrderUuid}</span>
                  </p>
                ) : null}
              </>
            ) : order.cdekTrackNumber ? (
              <>
                <p className="text-gray-900">
                  <span className="font-medium">Трек-номер:</span>{' '}
                  <span className="font-mono text-xs">{order.cdekTrackNumber}</span>
                </p>
                <a
                  href={getCdekTrackingLink(order.cdekTrackNumber) ?? '#'}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-block text-sm text-indigo-600 hover:text-indigo-800"
                >
                  Открыть трекинг СДЭК
                </a>
                {order.cdekOrderUuid ? (
                  <p className="mt-1 text-xs text-gray-500">
                    UUID: <span className="font-mono">{order.cdekOrderUuid}</span>
                  </p>
                ) : null}
              </>
            ) : order.cdekOrderUuid ? (
              <>
                <p className="text-gray-600">
                  <span className="font-medium">UUID:</span>{' '}
                  <span className="font-mono text-xs">{order.cdekOrderUuid}</span>
                </p>
                <p className="mt-1 text-xs text-gray-500">Трек-номер ещё не присвоен</p>
              </>
            ) : null}
            {order.status === 'paid' && (
              <div className="mt-2 flex flex-wrap gap-3">
                {!order.cdekOrderUuid || !!order.cdekOrderError ? (
                  <button
                    type="button"
                    disabled={cdekLoadingId === order.id}
                    onClick={() => handleCreateCdekShipment(order.id)}
                    className="text-sm font-medium text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
                  >
                    {cdekLoadingId === order.id ? 'Создание…' : order.cdekOrderError ? 'Повторить создание отгрузки СДЭК' : 'Создать отгрузку в СДЭК'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={cdekLoadingId === order.id}
                    onClick={() => handleCreateCdekShipment(order.id, true)}
                    className="text-sm font-medium text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
                  >
                    {cdekLoadingId === order.id ? 'Пересоздание…' : 'Пересоздать отгрузку'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {order.yookassaPaymentId ? (
          <div className="mt-4 pt-3 border-t border-gray-200">
            <h3 className="text-sm font-semibold text-gray-700 mb-2">ЮKassa</h3>
            <p className="text-xs text-gray-500">
              Payment ID: <span className="font-mono">{order.yookassaPaymentId}</span>
            </p>
            {order.status === 'pending' ? (
              <div className="mt-2 flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={yookassaLoadingId === order.id}
                  onClick={() => handleSyncYookassaPayment(order.id)}
                  className="text-sm font-medium text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
                >
                  {yookassaLoadingId === order.id ? 'Проверка…' : 'Проверить оплату ЮKassa'}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className="admin-container">
      <div className="admin-content">
        <h1 className="text-2xl md:text-3xl font-bold text-gray-900 mb-4 md:mb-6">Заказы (CRM)</h1>

        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between mb-4">
          <div className="inline-flex rounded-lg border border-gray-200 bg-white p-1 text-sm">
            <button
              type="button"
              onClick={() => setMode('active')}
              className={`px-3 py-1.5 rounded-md ${
                mode === 'active'
                  ? 'bg-gray-900 text-white'
                  : 'text-gray-700 hover:bg-gray-50'
              }`}
            >
              Активные
            </button>
            <button
              type="button"
              onClick={() => setMode('trash')}
              className={`px-3 py-1.5 rounded-md ${
                mode === 'trash'
                  ? 'bg-gray-900 text-white'
                  : 'text-gray-700 hover:bg-gray-50'
              }`}
            >
              Корзина
            </button>
          </div>
          <div className="flex-1 md:max-w-md">
            <label htmlFor="order-search" className="block text-xs font-medium text-gray-500 mb-1">Поиск заказа</label>
            <input
              id="order-search"
              type="search"
              placeholder="№ сайта, номер OZON / СДЭК, телефон, ФИО"
              className="form-input w-full"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="status-filter" className="block text-xs font-medium text-gray-500 mb-1">Статус</label>
            <select id="status-filter" className="form-input text-sm" value={statusFilter}
              onChange={event => setStatusFilter(event.target.value as 'all' | 'payment_review')}>
              <option value="all">Все статусы</option>
              <option value="payment_review">Оплата получена — требуется проверка</option>
            </select>
          </div>
          <div>
            <label htmlFor="delivery-filter" className="block text-xs font-medium text-gray-500 mb-1">Доставка</label>
            <select id="delivery-filter" className="form-input text-sm" value={deliveryFilter}
              onChange={event => setDeliveryFilter(event.target.value as AdminDeliveryFilter)}>
              <option value="all">Все способы</option><option value="ozon">OZON</option>
              <option value="cdek">СДЭК</option><option value="pickup">Самовывоз</option><option value="ycp">Яндекс</option>
            </select>
          </div>
          {mode === 'active' ? (
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">
                  ЮKassa sync (pending)
                </label>
                <select
                  className="form-input text-sm"
                  value={yookassaBulkDays}
                  onChange={(e) => setYookassaBulkDays(parseInt(e.target.value, 10))}
                  disabled={yookassaBulkLoading}
                >
                  <option value={1}>1 день</option>
                  <option value={3}>3 дня</option>
                  <option value={7}>7 дней</option>
                  <option value={14}>14 дней</option>
                  <option value={30}>30 дней</option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => void handleBulkSyncYookassaPending()}
                disabled={yookassaBulkLoading}
                className="inline-flex items-center justify-center rounded-md border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-gray-800 shadow-sm hover:bg-gray-50 disabled:opacity-60"
              >
                {yookassaBulkLoading ? 'Синхронизация…' : 'Синхронизировать pending'}
              </button>
            </div>
          ) : null}
        </div>

        {mode === 'trash' && (
          <div className="card mb-4 border-amber-200 bg-amber-50/60">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
              <div className="text-sm text-amber-900">
                Заказы в корзине не учитываются в CRM и статистике. Через неделю после удаления они могут быть очищены окончательно.
              </div>
              <button
                type="button"
                onClick={handleCleanupTrash}
                disabled={cleanupLoading}
                className="inline-flex items-center justify-center rounded-md border border-amber-300 bg-amber-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-amber-700 disabled:opacity-60"
              >
                {cleanupLoading ? 'Очистка…' : 'Очистить корзину окончательно'}
              </button>
            </div>
          </div>
        )}

        <p className="mb-3 text-sm text-gray-500" role="status">Найдено заказов: {filteredOrders.length} из {orders.length}</p>
        {filteredOrders.length === 0 ? (
          <div className="card p-8 text-center text-gray-500">
            <p>Нет заказов по выбранным условиям</p>
            {searchTerm || deliveryFilter !== 'all' || statusFilter !== 'all' ? <button type="button" className="mt-2 text-indigo-700 hover:underline"
              onClick={() => { setSearchTerm(''); setDeliveryFilter('all'); setStatusFilter('all'); }}>Сбросить поиск и фильтр</button> : null}
          </div>
        ) : (
          <>
            {/* Мобильная версия: карточки */}
            <div className="md:hidden space-y-4">
              {filteredOrders.map((order) => (
                <div key={order.id} className="card p-4">
                  <div className="flex flex-col gap-2">
                    <p className="font-medium text-gray-900">{order.shippingInfo?.fullName ?? '—'}</p>
                    <p className="text-sm text-gray-600">{order.shippingInfo?.phoneMasked ?? '—'}</p>
                    <OrderIdentifiers order={order} onOpen={() => void handleOpenOrderPopup(order)} />
                    <div className="flex flex-wrap items-center gap-2 mt-1">
                      <span className="text-sm text-gray-600">{formatDate(order.createdAt)}</span>
                      <span className={`inline-flex px-2 py-0.5 text-xs font-medium rounded-full ${
                        getOrderStatusPresentation(order.status).badgeClassName
                      }`}>{getOrderStatusPresentation(order.status).label}</span>
                      {order.ycpCheckout?.refundRequired && <span className="text-xs font-medium text-amber-800">Проверить возврат Яндекса</span>}
                    </div>
                    <div className="mt-2 rounded-lg bg-gray-50 p-3">
                      <OrderFinancialCompactSummary financials={order.financials} />
                    </div>
                            {mode === 'trash' && order.deletedAt && (
                              <p className="text-xs text-gray-500">
                                В корзине с {formatDate(order.deletedAt)}
                              </p>
                            )}
                            <div className="flex flex-wrap items-center gap-3 mt-1">
                              <button
                                type="button"
                                onClick={() => setExpandedId(expandedId === order.id ? null : order.id)}
                                className="text-sm font-medium text-indigo-600 hover:text-indigo-800"
                              >
                                {expandedId === order.id ? 'Свернуть' : 'Подробнее'}
                              </button>
                              {mode === 'active' ? (
                                <button
                                  type="button"
                                  onClick={() => handleMoveToTrash(order.id)}
                                  disabled={trashActionLoading === order.id}
                                  className="text-xs font-medium text-red-600 hover:text-red-800 disabled:opacity-60"
                                >
                                  {trashActionLoading === order.id ? 'Перемещение…' : 'В корзину'}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleRestore(order.id)}
                                  disabled={trashActionLoading === order.id}
                                  className="text-xs font-medium text-green-700 hover:text-green-900 disabled:opacity-60"
                                >
                                  {trashActionLoading === order.id ? 'Восстановление…' : 'Восстановить'}
                                </button>
                              )}
                            </div>
                    {expandedId === order.id && (
                      <div className="mt-3 pt-3 border-t border-gray-100">{orderDetailBlock(order)}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Десктоп: таблица */}
            <div className="hidden md:block card overflow-hidden">
              <div className="table-responsive">
                <table className="table table-horizontal min-w-[980px]">
                  <thead>
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Клиент</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Дата</th>
                      <th className="w-[18rem] px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Сумма</th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Статус</th>
                      <th className="w-28 px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase" />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredOrders.map((order) => (
                      <React.Fragment key={order.id}>
                        <tr className="border-b border-gray-100 hover:bg-gray-50">
                          <td className="px-4 py-3 align-top text-sm">
                            <div className="font-medium text-gray-900">{order.shippingInfo?.fullName ?? '—'}</div>
                            <div className="text-gray-600 mt-0.5">{order.shippingInfo?.phoneMasked ?? '—'}</div>
                            <div className="mt-1"><OrderIdentifiers order={order} onOpen={() => void handleOpenOrderPopup(order)} /></div>
                            {mode === 'trash' && order.deletedAt && (
                              <div className="mt-1 text-xs text-gray-500">
                                В корзине с {formatDate(order.deletedAt)}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 align-top text-sm text-gray-600">{formatDate(order.createdAt)}</td>
                          <td className="px-4 py-3 align-top">
                            <OrderFinancialCompactSummary financials={order.financials} />
                          </td>
                          <td className="px-4 py-3 align-top">
                            <span className={`inline-flex px-2 py-0.5 text-xs font-medium rounded-full ${
                              getOrderStatusPresentation(order.status).badgeClassName
                            }`}>{getOrderStatusPresentation(order.status).label}</span>
                            {order.ycpCheckout?.refundRequired && <p className="mt-1 text-xs font-medium text-amber-800">Проверить возврат Яндекса</p>}
                          </td>
                          <td className="px-4 py-3 align-top">
                            <div className="flex flex-col items-end gap-1">
                              <button
                                type="button"
                                onClick={() => setExpandedId(expandedId === order.id ? null : order.id)}
                                className="text-sm font-medium text-indigo-600 hover:text-indigo-800"
                              >
                                {expandedId === order.id ? 'Свернуть' : 'Подробнее'}
                              </button>
                              {mode === 'active' ? (
                                <button
                                  type="button"
                                  onClick={() => handleMoveToTrash(order.id)}
                                  disabled={trashActionLoading === order.id}
                                  className="text-xs font-medium text-red-600 hover:text-red-800 disabled:opacity-60"
                                >
                                  {trashActionLoading === order.id ? 'Перемещение…' : 'В корзину'}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleRestore(order.id)}
                                  disabled={trashActionLoading === order.id}
                                  className="text-xs font-medium text-green-700 hover:text-green-900 disabled:opacity-60"
                                >
                                  {trashActionLoading === order.id ? 'Восстановление…' : 'Восстановить'}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {expandedId === order.id && (
                          <tr key={`${order.id}-detail`} className="bg-gray-50/80">
                            <td colSpan={5} className="px-4 py-4">{orderDetailBlock(order)}</td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>
      {popupOrder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          role="presentation"
          onClick={() => setPopupOrder(null)}
        >
          <div
            className="flex max-h-[min(88vh,980px)] w-full max-w-4xl flex-col rounded-xl bg-white shadow-xl"
            role="dialog"
            aria-modal="true"
            aria-label={`Карточка заказа ${getOrderDisplayLabel(popupOrder)}`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-gray-200 p-4">
              <div>
                <h2 className="mb-1 text-lg font-semibold text-gray-900">Карточка заказа</h2>
                <OrderIdentifiers order={popupOrder} />
                {popupOrder.orderNumber != null ? (
                  <p className="text-xs text-gray-400 font-mono break-all" title="Внутренний ID">{popupOrder.id}</p>
                ) : null}
                <p className="text-sm text-gray-600">{formatDate(popupOrder.createdAt)}</p>
              </div>
              <button
                type="button"
                onClick={() => setPopupOrder(null)}
                className="rounded-md px-2 py-1 text-sm text-gray-600 hover:bg-gray-100 hover:text-gray-900"
              >
                Закрыть
              </button>
            </div>
            <div className="min-h-0 overflow-y-auto p-4 space-y-4">
              <div className="grid gap-2 text-sm text-gray-700 sm:grid-cols-2">
                <p><span className="font-medium">Статус:</span> {getOrderStatusPresentation(popupOrder.status).label}</p>
                <p><span className="font-medium">Промокод:</span> {popupOrder.promoCode?.code ?? '—'}</p>
              </div>
              <OrderFinancialBreakdownPanel
                financials={(popupOrderDetail ?? popupOrder).financials}
                title="Сумма заказа"
              />
              <div>
                <h3 className="mb-2 text-sm font-semibold text-gray-700">Состав заказа</h3>
                {popupLoading ? (
                  <p className="text-sm text-gray-500">Загрузка состава заказа...</p>
                ) : popupError ? (
                  <p className="text-sm text-red-600">{popupError}</p>
                ) : popupOrderDetail?.items && popupOrderDetail.items.length > 0 ? (
                  <div className="overflow-x-auto rounded border border-gray-200">
                    <table className="min-w-full text-sm">
                      <thead className="bg-gray-50 text-gray-600">
                        <tr>
                          <th className="px-3 py-2 text-left font-medium">Товар</th>
                          <th className="px-3 py-2 text-right font-medium">Кол-во</th>
                          <th className="px-3 py-2 text-right font-medium">Цена</th>
                          <th className="px-3 py-2 text-right font-medium">Сумма</th>
                        </tr>
                      </thead>
                      <tbody>
                        {popupOrderDetail.items.map((item) => (
                          <tr key={item.id} className="border-t border-gray-100">
                            <td className="px-3 py-2 text-gray-800">{item.product.title}</td>
                            <td className="px-3 py-2 text-right text-gray-700">{item.quantity}</td>
                            <td className="px-3 py-2 text-right text-gray-700">{item.price.toFixed(2)} ₽</td>
                            <td className="px-3 py-2 text-right text-gray-700">{(item.price * item.quantity).toFixed(2)} ₽</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-sm text-gray-500">В составе заказа пока нет товаров.</p>
                )}
              </div>
              {mode === 'active' && <UnfPackingPanel order={popupOrder} />}
              <div>
                <h3 className="mb-2 text-sm font-semibold text-gray-700">
                  {popupOrder.shippingInfo?.deliveryMethod === 'pickup' ? 'Самовывоз' : 'Доставка'}
                </h3>
                {popupOrder.shippingInfo ? (
                  <div className="space-y-1 break-words text-sm text-gray-700">
                    <p><strong>{popupOrder.shippingInfo.fullName}</strong></p>
                    <p>{popupOrder.shippingInfo.phoneMasked}</p>
                    <p>{popupOrder.shippingInfo.city}</p>
                    <p>{popupOrder.shippingInfo.addressShort}</p>
                    {popupOrder.shippingInfo.deliveryMethod === 'ozon_pvz' ? <OzonShipmentPanel orderId={popupOrder.id} paid={popupOrder.status === 'paid'} onShipmentChange={handleOzonShipmentChange} /> : null}
                    {popupOrder.ycpCheckout && <YcpOrderPanel orderId={popupOrder.id} />}
                  </div>
                ) : (
                  <p className="text-sm text-gray-500">
                    {popupOrder.shippingInfo?.deliveryMethod === 'pickup'
                      ? 'Информация о самовывозе не указана.'
                      : 'Адрес доставки не указан.'}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
