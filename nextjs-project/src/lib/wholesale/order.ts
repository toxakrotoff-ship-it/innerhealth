export const maxQuantity = 9999
export const money = (value: number) => value.toLocaleString('ru-RU') + ' ₽'

export type WholesaleLine = {
  id: string
  title: string
  price: number
  retail: number
  quantity: number
}

export function orderTotal(lines: WholesaleLine[]) {
  return lines.reduce((sum, line) => sum + line.quantity * line.price, 0)
}

export function orderSummary(lines: WholesaleLine[], total: number) {
  return [
    ...lines.map(
      (line) =>
        `${line.title} — ${line.quantity} шт. × ${money(line.price)} = ${money(line.quantity * line.price)}`,
    ),
    `Итого без доставки: ${money(total)}`,
  ].join('\n')
}
