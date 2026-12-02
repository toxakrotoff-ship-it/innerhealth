/** Checkout requires a known reservable quantity and valid parcel measurements. */
export function isYcpProductEligible(product: {
  quantity: number | null
  weight: number | null
  length: number | null
  width: number | null
  height: number | null
}): boolean {
  return [product.quantity, product.weight, product.length, product.width, product.height]
    .every(value => value !== null && Number.isSafeInteger(value) && value > 0)
}
