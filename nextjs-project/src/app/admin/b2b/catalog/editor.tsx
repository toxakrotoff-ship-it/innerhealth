import Image from 'next/image'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { imageSource } from '@/app/b2b/catalog/photo'
import type { CatalogChange } from '@/lib/wholesale/catalog'
import {
  changePrices,
  groups,
  itemTitle,
  originalDeck,
  type CatalogState,
  type Item,
  type PriceTarget,
} from '@/lib/wholesale/model'
import { money } from '@/lib/wholesale/order'

export type Editor = { kind: 'item'; item?: Item } | { kind: 'prices'; items: Item[] } | { kind: 'deck' }
type Failure = { message: string; conflict?: boolean }
type Props = {
  editor: Editor
  catalog: CatalogState
  onClose: () => void
  onReload: () => void
  onSave: (change: CatalogChange) => Promise<Failure | null>
}

export function Preview({ item }: { item: Item }) {
  const src = imageSource(item)
  return src ? (
    <Image className="preview" src={src} width={56} height={56} alt="" />
  ) : (
    <span className="preview">IH</span>
  )
}

async function upload(file: File, pdf: boolean) {
  if (file.size > 9 * 1024 * 1024) throw new Error('Максимальный размер файла — 9 МБ.')
  const form = new FormData()
  form.set('file', file, pdf ? 'wholesale.pdf' : 'wholesale.jpg')
  const res = await fetch('/api/admin/product-documents/upload', { method: 'POST', body: form })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Загрузка не удалась.')
  if (pdf ? data.mimeType !== 'application/pdf' : !data.mimeType.startsWith('image/'))
    throw new Error(pdf ? 'Выберите документ PDF.' : 'Выберите JPG, PNG или WebP.')
  return data.url as string
}

function Fields({ item, items }: { item?: Item; items: Item[] }) {
  const [option, setOption] = useState(item?.option ?? '')
  const [customOption, setCustomOption] = useState(false)
  const [group, setGroup] = useState(item?.group ?? 0)
  const [family, setFamily] = useState(item?.family ?? '')
  const [preview, setPreview] = useState('')
  const [restore, setRestore] = useState(false)
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview)
    },
    [preview],
  )
  const families = new Map(
    items
      .filter((p) => p.group === group)
      .map((p) => [p.family, p.family === 'broth' ? 'Куриный и говяжий бульоны' : p.heading || p.label]),
  )
  const current = item ? imageSource({ ...item, image: restore ? null : item.image }) : null
  const src = preview || current
  return (
    <>
      <div className="fields">
        <label>
          Название товара
          <input name="label" required maxLength={100} defaultValue={item?.label} />
        </label>
        <label>
          Фасовка
          <input
            name="format"
            required
            maxLength={64}
            placeholder="Например, 90 г"
            defaultValue={item?.format}
            onChange={(e) => {
              if (item && item.option.includes(item.format) && !customOption) {
                setOption(item.option.replace(item.format, e.target.value))
              }
            }}
          />
        </label>
        <label>
          Опт, ₽<input type="number" name="price" min="1" max="1000000" required defaultValue={item?.price} />
        </label>
        <label>
          РРЦ, ₽
          <input type="number" name="retail" min="1" max="1000000" required defaultValue={item?.retail} />
        </label>
        <label>
          Остаток, шт.
          <input
            type="number"
            name="stock"
            min="0"
            max="1000000000"
            placeholder="Без лимита"
            defaultValue={item?.stock ?? ''}
          />
        </label>
        <div className="checks">
          <label>
            <input type="checkbox" name="enabled" defaultChecked={item?.enabled ?? true} />
            Показывать в прайсе
          </label>
          <label>
            <input type="checkbox" name="inStock" defaultChecked={item?.inStock ?? true} />
            Принимать заявки
          </label>
        </div>
      </div>
      <p>
        При нулевом остатке или отключённом приёме заявок товар попадает в стоп-лист. Пустой остаток не
        ограничивает количество.
      </p>
      <div className="fields">
        <label>
          Категория
          <select
            name="group"
            value={group}
            onChange={(e) => {
              setGroup(Number(e.target.value))
              setFamily('')
            }}
          >
            {groups.map((name, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Общая карточка
          <select name="family" value={family} onChange={(e) => setFamily(e.target.value)}>
            <option value="">Отдельная карточка</option>
            {[...families].map(([id, label]) => (
              <option value={id} key={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Подпись варианта
          <input
            name="option"
            maxLength={64}
            value={option}
            onChange={(e) => {
              setCustomOption(true)
              setOption(e.target.value)
            }}
            placeholder="По умолчанию фасовка"
          />
        </label>
        <label>
          Заголовок карточки
          <input
            name="heading"
            maxLength={100}
            defaultValue={item?.heading === item?.label ? '' : item?.heading}
            placeholder="По умолчанию название"
          />
        </label>
      </div>
      <label>
        Описание
        <textarea name="description" rows={3} maxLength={1500} defaultValue={item?.description} />
      </label>
      <div className="fileBox">
        {src && (
          <Image className="preview" src={src} alt="Фото товара" unoptimized width={100} height={100} />
        )}
        <div>
          <label>
            Фото товара
            <input
              name="file"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0]
                setPreview(file ? URL.createObjectURL(file) : '')
                setRestore(false)
              }}
            />
          </label>
          {item?.image && !preview && (
            <label className="check">
              <input
                type="checkbox"
                name="restore"
                checked={restore}
                onChange={(e) => setRestore(e.target.checked)}
              />
              {item.photo == null ? 'Убрать фото' : 'Вернуть исходное фото'}
            </label>
          )}
          <p>JPG, PNG или WebP до 9 МБ. Лучше квадратное фото.</p>
        </div>
      </div>
      <details>
        <summary>Характеристики и слова для поиска</summary>
        <p>После изменения фасовки проверьте значения для одной упаковки.</p>
        {[0, 1, 2].map((i) => (
          <div key={i} className="fields">
            <label>
              Значение {i + 1}
              <input name={'value' + i} maxLength={24} defaultValue={item?.facts[i]?.[0]} placeholder="30" />
            </label>
            <label>
              Подпись {i + 1}
              <input
                name={'fact' + i}
                maxLength={60}
                defaultValue={item?.facts[i]?.[1]}
                placeholder="порций"
              />
            </label>
          </div>
        ))}
        <label>
          Слова для поиска
          <input name="aliases" maxLength={300} defaultValue={item?.aliases} />
        </label>
      </details>
    </>
  )
}

async function readItem(form: FormData, original?: Item): Promise<Item> {
  const text = (key: string) => String(form.get(key) ?? '').trim()
  const id = original?.id ?? crypto.randomUUID()
  const facts: Item['facts'] = []
  for (let i = 0; i < 3; i++) {
    const value = text('value' + i),
      label = text('fact' + i)
    if (!value && !label) continue
    if (!value || !label)
      throw new Error('Укажите значение и подпись характеристики ' + (i + 1) + ' или очистите оба поля.')
    facts.push([value, label])
  }
  if (!text('label') || !text('format')) throw new Error('Укажите название и фасовку.')
  const file = form.get('file') as File
  return {
    id,
    photo: original?.photo ?? null,
    image: file?.size ? await upload(file, false) : form.has('restore') ? null : (original?.image ?? null),
    group: Number(text('group')),
    family: text('family') || crypto.randomUUID(),
    label: text('label'),
    heading: text('heading'),
    format: text('format'),
    option: text('option'),
    aliases: text('aliases'),
    description: text('description'),
    facts,
    price: Number(text('price')),
    retail: Number(text('retail')),
    stock: text('stock') === '' ? null : Number(text('stock')),
    enabled: form.has('enabled'),
    inStock: form.has('inStock'),
  }
}

export function CatalogDialog({ editor, catalog, onClose, onSave, onReload }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState<Failure | null>(null)
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState<PriceTarget>('price')
  const [percent, setPercent] = useState('')
  const [restore, setRestore] = useState(false)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  const delta = Number(percent)
  const preview =
    editor.kind === 'prices'
      ? editor.items.map((item) => ({ item, next: changePrices(item, target, delta) }))
      : []
  const invalidPrices =
    editor.kind === 'prices' &&
    (!delta ||
      preview.some(({ next: p }) => Math.min(p.price, p.retail) < 1 || Math.max(p.price, p.retail) > 1000000))
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || invalidPrices) return
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError(null)
    try {
      const { version } = catalog
      let change: CatalogChange
      if (editor.kind === 'deck') {
        change = {
          action: 'presentation',
          version,
          url: restore ? null : await upload(form.get('file') as File, true),
        }
      } else if (editor.kind === 'prices') {
        change = { action: 'prices', version, ids: editor.items.map((p) => p.id), target, percent: delta }
      } else {
        change = { action: 'save', version, item: await readItem(form, editor.item), create: !editor.item }
      }
      setError(await onSave(change))
    } catch (e) {
      setError({ message: e instanceof Error ? e.message : 'Не удалось сохранить изменения.' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="editor-title"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onClose()
      }}
    >
      <form onSubmit={submit}>
        <div className="dialogHead">
          <h2 id="editor-title">
            {editor.kind === 'prices'
              ? 'Изменение цен'
              : editor.kind === 'deck'
                ? 'Презентация'
                : editor.item
                  ? 'Редактирование товара'
                  : 'Новый товар'}
          </h2>
          <button type="button" className="textButton" aria-label="Закрыть" disabled={busy} onClick={onClose}>
            ×
          </button>
        </div>
        <div className="formScroll">
          <fieldset disabled={busy}>
            {editor.kind === 'item' ? (
              <Fields item={editor.item} items={catalog.items} />
            ) : editor.kind === 'prices' ? (
              <>
                <div className="fields">
                  <label>
                    Какие цены
                    <select value={target} onChange={(e) => setTarget(e.target.value as PriceTarget)}>
                      <option value="price">Только опт</option>
                      <option value="retail">Только РРЦ</option>
                      <option value="both">Опт и РРЦ</option>
                    </select>
                  </label>
                  <label>
                    Изменение, %
                    <input
                      type="number"
                      placeholder="Например, −5 или 10"
                      min="-99.99"
                      max="1000"
                      step="0.01"
                      required
                      value={percent}
                      onChange={(e) => setPercent(e.target.value)}
                    />
                  </label>
                </div>
                <p>
                  Выбрано позиций: {preview.length}. Для снижения укажите минус. Округление до целого рубля.
                </p>
                {invalidPrices && delta !== 0 && (
                  <p role="alert">Цена должна остаться в пределах от 1 до 1 000 000 ₽.</p>
                )}
                {preview.map(({ item, next }) => (
                  <div className="change" key={item.id}>
                    <span>{itemTitle(item)}</span>
                    <span>
                      {target !== 'retail' && (
                        <span>
                          Опт {money(item.price)} → <b>{money(next.price)}</b>
                        </span>
                      )}
                      {target !== 'price' && (
                        <span>
                          РРЦ {money(item.retail)} → <b>{money(next.retail)}</b>
                        </span>
                      )}
                    </span>
                  </div>
                ))}
              </>
            ) : (
              <>
                <a
                  className="backlink"
                  href={catalog.presentation ?? originalDeck}
                  target="_blank"
                  rel="noreferrer"
                >
                  Открыть текущую презентацию ↗
                </a>
                <label>
                  Новая презентация, PDF
                  <input
                    type="file"
                    name="file"
                    required={!restore}
                    disabled={restore}
                    accept="application/pdf"
                  />
                </label>
                <p>До 9 МБ. После сохранения партнёры смогут скачать этот файл внизу каталога.</p>
                {catalog.presentation && (
                  <label className="check">
                    <input type="checkbox" checked={restore} onChange={(e) => setRestore(e.target.checked)} />
                    Вернуть исходную презентацию
                  </label>
                )}
              </>
            )}
          </fieldset>
        </div>
        <div className="dialogFoot">
          {error && <div role="alert">{error.message}</div>}
          <div className="actions">
            <button type="button" disabled={busy} onClick={onClose}>
              Отмена
            </button>
            {error?.conflict ? (
              <button type="button" onClick={onReload}>
                Обновить список
              </button>
            ) : (
              <button className="primary" type="submit" disabled={busy || invalidPrices}>
                {busy ? 'Сохранение…' : editor.kind === 'prices' ? 'Применить цены' : 'Сохранить'}
              </button>
            )}
          </div>
        </div>
      </form>
    </dialog>
  )
}
