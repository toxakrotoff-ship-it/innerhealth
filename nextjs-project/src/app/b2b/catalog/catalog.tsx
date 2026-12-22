'use client'

import { useEffect, useRef, useState } from 'react'
import { B2bForm } from '@/components/site/b2b-form'
import type { WholesaleProduct as Product } from '@/lib/wholesale/catalog'
import { money, orderTotal, orderSummary, type WholesaleLine } from '@/lib/wholesale/order'
import { groups, stockLimit } from '@/lib/wholesale/model'
import { searchProducts } from './products'
import { Thumbnail, ProductPhoto } from './photo'

type Quantities = Record<string, number>
const storageKey = 'ih-wholesale-cart-v2'

function restoreCart(products: Product[]): Quantities {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}')
    const quantities: Quantities = {}
    for (const product of products) {
      const savedLine = saved?.[product.id]
      const n = savedLine?.quantity
      if (savedLine?.title === product.title && Number.isInteger(n) && n > 0 && product.available) {
        quantities[product.id] = Math.min(n, stockLimit(product))
      }
    }
    return quantities
  } catch {
    return {}
  }
}

function Stepper({
  product,
  value,
  change,
}: {
  product: Product
  value: number
  change: (n: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const limit = stockLimit(product)
  if (!product.available) return <span className="stop">Временно недоступен</span>
  return (
    <div className={value ? 'step active' : 'step'}>
      <button disabled={!value} onClick={() => change(value - 1)} aria-label="Уменьшить">
        −
      </button>
      <input
        inputMode="numeric"
        aria-label={`Количество, шт. — ${product.title}`}
        maxLength={4}
        value={draft ?? value}
        onFocus={(e) => e.target.select()}
        onBlur={() => {
          if (draft === '') change(0)
          setDraft(null)
        }}
        onChange={(e) => {
          const text = e.target.value.replace(/\D/g, '').slice(0, 4)
          const bounded = Math.min(Number(text), limit)
          setDraft(text ? String(bounded) : '')
          if (text) change(bounded)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
      />
      <button disabled={value >= limit} onClick={() => change(value + 1)} aria-label="Увеличить">
        +
      </button>
    </div>
  )
}

function OrderTools({ lines, version }: { lines: WholesaleLine[]; version: number }) {
  const [message, setMessage] = useState('')
  const [fallback, setFallback] = useState('')
  const [outdated, setOutdated] = useState(false)
  async function checkVersion() {
    setFallback('')
    setMessage('')
    try {
      const response = await fetch('/api/b2b/catalog/version', { cache: 'no-store' })
      if (!response.ok) throw new Error()
      if ((await response.json()).version === version) return true
      setOutdated(true)
    } catch {
      setMessage('Не удалось проверить цены. Попробуйте ещё раз.')
    }
    return false
  }
  if (outdated)
    return (
      <div className="tools" role="status">
        <p>Прайс изменился. Обновите каталог и проверьте корзину.</p>
        <button onClick={() => window.location.reload()}>Обновить каталог</button>
      </div>
    )
  async function copy() {
    if (!(await checkVersion())) return
    const text =
      'Здравствуйте! Прошу подтвердить наличие и условия оптового заказа INNER HEALTH.\n\n' +
      orderSummary(lines, orderTotal(lines))
    try {
      await navigator.clipboard.writeText(text)
      setMessage('Заявка скопирована')
    } catch {
      setFallback(text)
      setMessage('Выделите и скопируйте текст заявки.')
    }
  }
  async function download() {
    if (!(await checkVersion())) return
    try {
      const { makePDF } = await import('./order-pdf')
      const url = URL.createObjectURL(makePDF(lines))
      const link = document.createElement('a')
      link.href = url
      link.download = `INNER_HEALTH_${new Date().toLocaleDateString('ru-RU')}.pdf`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch {
      setMessage('Не удалось создать PDF. Можно скопировать заявку.')
    }
  }
  return (
    <div className="tools">
      <button onClick={download}>Сохранить в PDF</button>
      <button onClick={copy}>Скопировать заявку</button>
      {message && <p role="status">{message}</p>}
      {fallback && <textarea readOnly onFocus={(e) => e.target.select()} value={fallback} />}
    </div>
  )
}

export function WholesaleCatalog({ products, version }: { products: Product[]; version: number }) {
  const [quantities, setQuantities] = useState<Quantities>({})
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState(-1)
  const [onlyAvailable, setOnlyAvailable] = useState(false)
  const [detail, setDetail] = useState<Product | null>(null)
  const [mode, setMode] = useState<'basket' | 'checkout' | 'sent'>('basket')
  const [pending, setPending] = useState(false)
  const results = useRef<HTMLElement>(null)
  const cart = useRef<HTMLDialogElement>(null)
  const details = useRef<HTMLDialogElement>(null)
  useEffect(() => setQuantities(restoreCart(products)), [products])

  function save(next: Quantities) {
    setQuantities(next)
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify(
          Object.fromEntries(
            products
              .filter((p) => next[p.id] > 0)
              .map((p) => [p.id, { title: p.title, quantity: next[p.id] }]),
          ),
        ),
      )
    } catch {
      /* Private browsing may block storage. */
    }
  }
  function step(product: Product) {
    return (
      <Stepper
        key={product.id}
        product={product}
        value={quantities[product.id] || 0}
        change={(n) => save({ ...quantities, [product.id]: n })}
      />
    )
  }
  function showProduct(product: Product) {
    setDetail(product)
    details.current?.showModal()
    if (details.current) details.current.scrollTop = 0
  }
  function openCart(nextMode: 'basket' | 'checkout') {
    setMode(nextMode)
    cart.current?.showModal()
    if (cart.current) cart.current.scrollTop = 0
  }
  const lines = products
    .filter((p) => p.available && quantities[p.id] > 0)
    .map((p) => ({ ...p, quantity: quantities[p.id] }))
  const count = lines.reduce((sum, line) => sum + line.quantity, 0)
  const matches = searchProducts(
    products.filter((p) => group < 0 || p.group === group),
    query,
  )
  const visible = onlyAvailable ? matches.filter((p) => p.available) : matches

  const variants = detail ? products.filter((p) => p.family === detail.family) : []
  const amount = detail ? quantities[detail.id] || 0 : 0
  return (
    <>
      <header>
        <label className="search">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <circle cx="10" cy="10" r="7" />
            <path d="m15 15 6 6" />
          </svg>
          <input
            type="search"
            value={query}
            maxLength={120}
            onChange={(e) => {
              setQuery(e.target.value)
              const main = results.current
              if (main && main.getBoundingClientRect().top < 0) {
                main.scrollIntoView({ block: 'start', behavior: 'instant' })
              }
            }}
            placeholder="Найти продукт"
            aria-label="Найти продукт"
          />
        </label>
        <button id="basket" data-filled={count > 0} onClick={() => openCart('basket')}>
          Корзина <span aria-live="polite">{count > 0 && `· ${count}`}</span>
        </button>
      </header>
      <main ref={results}>
        <nav aria-label="Категории">
          {['Все', 'Бульоны', 'Коллаген', 'Грибы', 'Другие'].map(
            (name, i) =>
              (i === 0 || products.some((p) => p.group === i - 1)) && (
                <button key={name} aria-pressed={group === i - 1} onClick={() => setGroup(i - 1)}>
                  {name}
                </button>
              ),
          )}
        </nav>
        <div className="avail">
          <label>
            <input
              role="switch"
              type="checkbox"
              checked={onlyAvailable}
              onChange={(e) => setOnlyAvailable(e.target.checked)}
            />
            Только в наличии
          </label>
          <span role="status">
            {onlyAvailable ? `${visible.length} из ${matches.length}` : `Товаров: ${visible.length}`}
          </span>
        </div>
        {groups.map((name, index) => {
          const rows = visible.filter((p) => p.group === index)
          if (!rows.length) return null
          return (
            <section key={name}>
              <h2>{name}</h2>
              <div className="labels">
                <span>Продукт</span>
                <span>Формат</span>
                <span>Опт</span>
                <span>РРЦ</span>
                <span>Количество, шт.</span>
              </div>
              {rows.map((p) => (
                <div key={p.id} className="row">
                  <button
                    className="product"
                    aria-haspopup="dialog"
                    aria-label={`Открыть товар — ${p.title}`}
                    onClick={() => showProduct(p)}
                  >
                    <Thumbnail photo={p.photo} image={p.image} />
                    <span>
                      {p.label}
                      <span className="mobile sub">{p.format}</span>
                      <span className="see">Подробнее →</span>
                    </span>
                  </button>
                  <span className="unit">{p.format}</span>
                  <span className="price">
                    <span className="mobile">Опт </span>
                    {money(p.price)}
                    <small className="mobile">РРЦ {money(p.retail)}</small>
                  </span>
                  <span className="base">{money(p.retail)}</span>
                  <div className="quantity">
                    {step(p)}
                    {p.available && p.stock != null && <small>Остаток {p.stock} шт.</small>}
                  </div>
                </div>
              ))}
            </section>
          )
        })}
        {!visible.length && (
          <p className="empty">
            {matches.length ? 'Сейчас нет в наличии.' : 'Ничего не найдено.'}{' '}
            <button
              onClick={() => {
                setQuery('')
                setGroup(-1)
                setOnlyAvailable(false)
              }}
            >
              Сбросить фильтры
            </button>
          </p>
        )}
      </main>
      <dialog ref={details} id="detail" aria-labelledby="detail-title" onClose={() => setDetail(null)}>
        <button className="close" aria-label="Закрыть" onClick={() => details.current?.close()}>
          ×
        </button>
        {detail && (
          <div className="detailgrid">
            <ProductPhoto photo={detail.photo} image={detail.image} title={detail.title} />
            <div className="description">
              <small>{groups[detail.group]}</small>
              <h2 id="detail-title">{detail.heading || detail.label}</h2>
              {variants.length > 1 && (
                <div className="options">
                  {variants.map((p) => (
                    <button key={p.id} aria-pressed={p.id === detail.id} onClick={() => showProduct(p)}>
                      {p.option || p.format}
                    </button>
                  ))}
                </div>
              )}
              <div className="cost">
                <small>Оптовая цена</small>
                <strong>{money(detail.price)}</strong>
                <small>РРЦ {money(detail.retail)}</small>
              </div>
              {detail.facts.length > 0 && (
                <div
                  className="facts"
                  style={{ gridTemplateColumns: `repeat(${detail.facts.length},minmax(0,1fr))` }}
                >
                  {detail.facts.map(([v, k], index) => (
                    <div key={index}>
                      <span>{v}</span>
                      {k}
                    </div>
                  ))}
                </div>
              )}
              <p>{detail.description}</p>
              <small>
                {detail.format}
                {detail.available && detail.stock != null && ` · Остаток ${detail.stock} шт.`}
              </small>
              <div className="detailfoot">
                <div className="spread">
                  {step(detail)}
                  <button
                    className="action"
                    onClick={() => {
                      if (detail.available && !amount) save({ ...quantities, [detail.id]: 1 })
                      details.current?.close()
                    }}
                  >
                    {!detail.available ? 'К каталогу' : amount ? 'Готово' : 'В корзину'}
                  </button>
                </div>
                {amount > 0 && (
                  <small aria-live="polite">
                    В корзине {amount} шт. · {money(amount * detail.price)}
                  </small>
                )}
              </div>
            </div>
          </div>
        )}
      </dialog>
      <dialog
        ref={cart}
        id="cart"
        aria-labelledby="cart-title"
        onCancel={(e) => {
          if (pending) e.preventDefault()
        }}
        onClose={() => setMode('basket')}
      >
        <div className="spread">
          <h2 id="cart-title">
            {mode === 'basket' ? 'Корзина' : mode === 'sent' ? 'Заявка отправлена' : 'Оптовая заявка'}
          </h2>
          <button
            className="close"
            aria-label="Закрыть"
            disabled={pending}
            onClick={() => cart.current?.close()}
          >
            ×
          </button>
        </div>
        {mode === 'sent' ? (
          <p role="status">Спасибо! Менеджер свяжется с вами и подтвердит наличие и условия поставки.</p>
        ) : !count ? (
          <>
            <p className="empty">Выберите товары и укажите количество.</p>
            <button className="action" onClick={() => cart.current?.close()}>
              В каталог
            </button>
          </>
        ) : (
          <>
            {lines.map((p) => (
              <div className="line" key={p.id}>
                {mode === 'basket' && <Thumbnail photo={p.photo} image={p.image} />}
                <div>
                  {p.label}
                  <small>
                    {p.format} · {mode === 'checkout' && `${p.quantity} шт. × `}
                    {money(p.price)}
                  </small>
                </div>
                <div className="spread">
                  {mode === 'basket' && step(p)}
                  <b>{money(p.price * p.quantity)}</b>
                </div>
              </div>
            ))}
            <div className="spread total">
              Итого без доставки <b>{money(orderTotal(lines))}</b>
            </div>
            <p className="info">Наличие и условия поставки подтвердит менеджер.</p>
            {mode === 'basket' ? (
              <>
                <button className="action" onClick={() => openCart('checkout')}>
                  Оформить заявку
                </button>
                <OrderTools version={version} key={JSON.stringify(quantities)} lines={lines} />
                <div className="spread tools">
                  <button onClick={() => cart.current?.close()}>Продолжить выбор</button>
                  <button
                    onClick={() => {
                      if (confirm('Очистить корзину?')) save({})
                    }}
                  >
                    Очистить корзину
                  </button>
                </div>
              </>
            ) : (
              <>
                <OrderTools version={version} lines={lines} />
                <B2bForm
                  successMessage="Заявка отправлена"
                  orderItems={lines}
                  onPendingChange={setPending}
                  onSubmitted={() => {
                    save({})
                    setMode('sent')
                    if (cart.current) cart.current.scrollTop = 0
                  }}
                />
                <button className="back" disabled={pending} onClick={() => openCart('basket')}>
                  Вернуться в корзину
                </button>
              </>
            )}
          </>
        )}
      </dialog>
    </>
  )
}
