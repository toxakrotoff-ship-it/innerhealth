import type { BrandId } from '@/lib/brand/brand'
import { wholesalePurposeV1 } from '@/lib/wholesale/consent'

const commonFields = ['Фамилия, имя, отчество.', 'Электронный адрес.', 'Номера телефонов.']
const wholesaleFields = ['Город.', 'Формат сотрудничества.', 'Сведения о составе и содержании заявки.']

export function privacySections(brandId: BrandId) {
  const wholesale = brandId === 'inner'
  const fields = wholesale ? [...commonFields, ...wholesaleFields] : commonFields
  const count = fields.length
  return {
    fields,
    analytics: `5.${count + 1}.`,
    definition: `5.${count + 2}.`,
    special: `5.${count + 3}.`,
    disclosure: `5.${count + 4}.`,
    consent: `5.${count + 5}`,
    wholesalePurpose: wholesale ? wholesalePurposeV1 : null,
  }
}
