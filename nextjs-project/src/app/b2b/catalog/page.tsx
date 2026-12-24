import type { Metadata } from 'next'
import Image, { getImageProps } from 'next/image'
import { notFound } from 'next/navigation'
import { getServerBrandContext } from '@/lib/brand/brand-server'
import { readWholesaleCatalog } from '@/services/wholesale.service'
import { originalDeck } from '@/lib/wholesale/model'
import { publishedProducts } from '@/lib/wholesale/catalog'
import { assets } from './products'
import { wholesaleImageLoader } from './image-loader'
import { WholesaleCatalog } from './catalog'
import './catalog.css'

export const metadata: Metadata = {
  title: 'Оптовый каталог',
  description: 'Оптовый каталог для партнёров INNER HEALTH',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

export default async function WholesalePage() {
  const { brandId } = await getServerBrandContext()
  if (brandId !== 'inner') notFound()
  const { items, presentation, version } = await readWholesaleCatalog()
  const model = getImageProps({
    loader: wholesaleImageLoader,
    src: assets + '/model.png',
    width: 390,
    height: 471,
    alt: '',
  })
  return (
    <div className="ih-wholesale">
      <div className="mast">
        <Image
          preload
          unoptimized
          className="cover"
          src={assets + '/base.png'}
          width="1786"
          height="570"
          alt="INNER HEALTH"
        />
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 470.5" className="model" aria-hidden="true">
          <defs>
            <clipPath id="silhouette">
              <path d="M78 0 Q33 21 20 73 Q11 103 7 135 Q-3 145 2 163 L9 179 L0 181 L0 191 L12 195 L15 206 Q3 232 13 263 L36 325 L51 369 Q59 394 126 375 C140 403 172 446 184 471 H390 V0 Z" />
            </clipPath>
          </defs>
          <image href={model.props.src} width="390" height="470.5" clipPath="url(#silhouette)" />
        </svg>
        <div className="caption">
          <h1>Функциональное питание</h1>
          <p>Оптовый каталог</p>
        </div>
      </div>
      <WholesaleCatalog version={version} products={publishedProducts(items)} />
      <footer id="partners">
        <h2>Оптовым партнёрам</h2>
        <p>
          Выберите продукцию и оформите заявку через корзину. Менеджер свяжется с вами для подтверждения
          заказа.
        </p>
        <details>
          <summary>Условия сотрудничества</summary>
          <dl>
            <dt>Минимальный заказ</dt>
            <dd>Минимальная сумма оптового заказа согласовывается индивидуально с каждым партнёром.</dd>
            <dt>Цены и оплата</dt>
            <dd>
              В корзине указаны оптовые цены. Менеджер подтвердит наличие и сумму заказа. Отправим заказ после
              100% предоплаты.
            </dd>
            <dt>Доставка и самовывоз</dt>
            <dd>
              Отправляем заказы по всей России через СДЭК. Доставку покупатель оплачивает отдельно. Также
              доступен самовывоз.
            </dd>
            <dt>Маркетплейсы</dt>
            <dd>Мы не поставляем продукцию INNER HEALTH партнёрам для перепродажи на маркетплейсах.</dd>
            <dt>Ценовая политика</dt>
            <dd>
              Для поддержания ценового позиционирования бренда INNER HEALTH рекомендуем партнёрам
              придерживаться розничных цен (РРЦ), указанных в актуальном каталоге. Партнёры самостоятельно
              определяют конечную цену реализации продукции.
            </dd>
          </dl>
        </details>
        <a
          className="ihdeck"
          href={presentation ?? originalDeck}
          download={presentation ? 'INNER_HEALTH.pdf' : 'INNER_HEALTH_01-21_v78.pdf'}
        >
          Скачать презентацию <span>PDF ↓</span>
        </a>
        <div className="ihcontacts">
          <span>INNER HEALTH</span>
          <a href="tel:+79891039192">+7 (989) 103-91-92</a>
          <a href="mailto:innerhealth@mail.ru">innerhealth@mail.ru</a>
        </div>
      </footer>
    </div>
  )
}
