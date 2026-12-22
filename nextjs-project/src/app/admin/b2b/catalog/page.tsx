'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { useAdminBrand } from '../../context/admin-brand'
import { useAdminBasePath } from '../../context/admin-base-path'
import { groups, itemTitle, stockLimit, type CatalogState, type Item } from '@/lib/wholesale/model'
import { money } from '@/lib/wholesale/order'
import { CatalogDialog, type Editor, Preview } from './editor'
import './editor.css'

const api = '/api/admin/b2b/catalog'
const statusNames = ['Все статусы', 'В наличии', 'Стоп-лист', 'Скрытые']
function status(item: Item) {
  return !item.enabled ? 3 : stockLimit(item) > 0 ? 1 : 2
}

export default function AdminCatalogPage() {
  const base = useAdminBasePath()
  const brand = useAdminBrand()
  const [catalog, setCatalog] = useState<CatalogState | null>(null)
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState(-1)
  const [filter, setFilter] = useState(0)
  const [selected, setSelected] = useState<string[]>([])
  const [editor, setEditor] = useState<Editor | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    if (brand !== 'inner') return
    setError('')
    try {
      const res = await fetch(api, { cache: 'no-store' })
      if (!res.ok) throw new Error()
      setCatalog(await res.json())
      setSelected([])
    } catch {
      setError('Не удалось загрузить прайс. Проверьте права и выбранный бренд.')
    }
  }, [brand])
  useEffect(() => {
    void load()
  }, [load])
  const items = catalog?.items ?? []
  const shown = items.filter(
    (p) =>
      (group < 0 || p.group === group) &&
      (!filter || status(p) === filter) &&
      itemTitle(p).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const selectedItems = items.filter((p) => selected.includes(p.id))
  const allShown = shown.length > 0 && shown.every((p) => selected.includes(p.id))
  function open(panel: Editor) {
    setNotice('')
    setEditor(panel)
  }
  function reset() {
    setQuery('')
    setGroup(-1)
    setFilter(0)
  }
  return (
    <div className="wholesale-admin">
      <Link href={`/${base}/b2b`} className="backlink">
        ← Заявки B2B
      </Link>
      <div className="heading">
        <div>
          <h1>Оптовый каталог</h1>
          {brand === 'inner' && catalog && (
            <p>
              Inner Health · Всего {items.length} · {items.filter((p) => status(p) === 1).length} в наличии
            </p>
          )}
        </div>
        {brand === 'inner' && catalog && (
          <div className="actions">
            <a className="control" href="/b2b/catalog" target="_blank" rel="noreferrer">
              Открыть прайс ↗
            </a>
            <button onClick={() => open({ kind: 'deck' })}>Презентация</button>
            <button className="primary" onClick={() => open({ kind: 'item' })}>
              + Добавить товар
            </button>
          </div>
        )}
      </div>
      {brand !== 'inner' ? (
        <p>Оптовый каталог доступен в разделе Inner Health.</p>
      ) : error ? (
        <div role="alert">
          {error} <button onClick={load}>Повторить</button>
        </div>
      ) : !catalog ? (
        <p>Загружаем прайс…</p>
      ) : (
        <>
          <div className="tableCard">
            <div className="filters">
              <input
                type="search"
                aria-label="Поиск по прайсу"
                placeholder="Название или фасовка"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <select aria-label="Категория" value={group} onChange={(e) => setGroup(Number(e.target.value))}>
                <option value={-1}>Все категории</option>
                {groups.map((name, i) => (
                  <option value={i} key={name}>
                    {name}
                  </option>
                ))}
              </select>
              <select aria-label="Статус" value={filter} onChange={(e) => setFilter(Number(e.target.value))}>
                {statusNames.map((name, i) => (
                  <option value={i} key={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div className="selection">
              <label>
                <input
                  type="checkbox"
                  aria-label="Выбрать все показанные"
                  disabled={!shown.length}
                  checked={allShown}
                  ref={(node) => {
                    if (node) node.indeterminate = !allShown && shown.some((p) => selected.includes(p.id))
                  }}
                  onChange={() =>
                    setSelected(
                      allShown
                        ? selected.filter((id) => !shown.some((p) => p.id === id))
                        : [...new Set([...selected, ...shown.map((p) => p.id)])],
                    )
                  }
                />
                {selected.length ? `Выбрано ${selected.length}` : `Выбрать все (${shown.length})`}
              </label>
              {selected.length > 0 && (
                <button className="textButton" onClick={() => setSelected([])}>
                  Сбросить
                </button>
              )}
              <button
                className="mass"
                disabled={!selected.length}
                onClick={() => open({ kind: 'prices', items: selectedItems })}
              >
                Изменить цены на %
              </button>
            </div>
            {notice && (
              <div className="notice" role="status">
                {notice}
              </div>
            )}
            <div className="gridRow titles">
              <span />
              <span>Товар и фасовка</span>
              <span>Опт</span>
              <span>РРЦ</span>
              <span>Остаток</span>
              <span>Статус</span>
              <span />
            </div>
            {shown.map((p) => (
              <div className="gridRow" key={p.id} data-selected={selected.includes(p.id)}>
                <input
                  type="checkbox"
                  checked={selected.includes(p.id)}
                  aria-label={`Выбрать ${itemTitle(p)}`}
                  onChange={(e) =>
                    setSelected(e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id))
                  }
                />
                <button
                  className="product"
                  aria-label={`Изменить ${itemTitle(p)}`}
                  onClick={() => open({ kind: 'item', item: p })}
                >
                  <Preview item={p} />
                  <span>
                    {p.label}
                    <small>{p.format}</small>
                  </span>
                </button>
                <b data-label="Опт">{money(p.price)}</b>
                <span data-label="РРЦ">{money(p.retail)}</span>
                <span data-label="Остаток">{p.stock === null ? '—' : p.stock + ' шт.'}</span>
                <span className={'state s' + status(p)}>
                  {status(p) === 3 ? 'Скрыт' : statusNames[status(p)]}
                </span>
                <button className="edit" onClick={() => open({ kind: 'item', item: p })}>
                  Изменить
                </button>
              </div>
            ))}
            {!shown.length && (
              <div className="filters">
                Нет подходящих товаров. <button onClick={reset}>Сбросить фильтры</button>
              </div>
            )}
          </div>
          <p className="caption">
            Прочерк означает, что остаток не задан. Заявки не списывают товар. Изменения не затрагивают
            розницу.
          </p>
          {editor && (
            <CatalogDialog
              editor={editor}
              catalog={catalog}
              onClose={() => setEditor(null)}
              onReload={() => {
                setEditor(null)
                void load()
              }}
              onSave={async (change) => {
                const res = await fetch(api, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(change),
                })
                const result = await res.json()
                if (!res.ok)
                  return {
                    message: result.error || 'Не удалось сохранить прайс.',
                    conflict: res.status === 409,
                  }
                setCatalog(result)
                if (editor.kind === 'item' && !editor.item) reset()
                setSelected([])
                setEditor(null)
                setNotice(
                  editor.kind === 'prices'
                    ? `Цены обновлены. Выбрано позиций: ${editor.items.length}.`
                    : editor.kind === 'deck'
                      ? 'Презентация обновлена.'
                      : 'Товар сохранён.',
                )
                return null
              }}
            />
          )}
        </>
      )}
    </div>
  )
}
