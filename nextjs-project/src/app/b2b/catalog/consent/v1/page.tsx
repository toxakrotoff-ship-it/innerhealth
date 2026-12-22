import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getServerBrandContext } from '@/lib/brand/brand-server'
import { wholesalePurposeV1 } from '@/lib/wholesale/consent'

export const metadata: Metadata = {
  title: 'Согласие на обработку персональных данных',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

export default async function WholesaleConsentPage() {
  if ((await getServerBrandContext()).brandId !== 'inner') notFound()

  return (
    <main className="min-h-screen bg-[#faf7f1] px-5 py-10 text-[#32261f]">
      <article className="mx-auto max-w-3xl space-y-5 leading-relaxed">
        <p className="text-sm text-[#62534b]">INNER HEALTH · Оптовая заявка · Версия v1</p>
        <h1 className="text-2xl font-semibold text-[#661d32] sm:text-3xl">
          Согласие на обработку персональных данных
        </h1>
        <p>
          Я свободно, своей волей и в своём интересе даю индивидуальному предпринимателю
          Кудимову Валерию Валерьевичу согласие на обработку моих персональных данных,
          которые я указываю в оптовой заявке на сайте innerhealth.ru.
        </p>
        <p>Цели обработки — {wholesalePurposeV1}</p>
        <p>
          Согласие распространяется на моё имя, адрес электронной почты, номер телефона,
          город (если указан), формат сотрудничества, сведения о составе и содержании заявки,
          включая выбранные товары, их количество и стоимость.
        </p>
        <p>
          Оператор вправе с использованием средств автоматизации и без них собирать,
          записывать, систематизировать, накапливать, хранить, уточнять, извлекать,
          использовать, блокировать, удалять и уничтожать эти данные в указанных целях.
        </p>
        <p>
          Я подтверждаю согласие, когда самостоятельно ставлю отметку в форме и нажимаю
          «Отправить заявку». Согласие действует до достижения целей обработки или до его отзыва.
        </p>
        <p>
          Я могу в любой момент отозвать согласие, направив письмо на{' '}
          <a className="underline" href="mailto:innerhealth@mail.ru">innerhealth@mail.ru</a>{' '}
          с пометкой «Отзыв согласия на обработку персональных данных». После отзыва
          оператор может продолжить обработку только при наличии иных законных оснований.
        </p>
      </article>
    </main>
  )
}
