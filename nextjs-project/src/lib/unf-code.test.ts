import { describe, it, expect } from 'vitest'
import { parseUnfCode } from './unf-code'

const gtin = '04006381333931'
const identity = '01' + gtin + '215ABCxyz123456'
const short = identity + '\x1d93ABCD'

describe('grocery GS1 Data Matrix', () => {
  it('uses the same identity for keyboard, GS1, short and long scans', () => {
    const expected = parseUnfCode(short)!
    expect(expected).toMatchObject({ tail: '3456', gtin })
    expect(expected.fingerprint).toHaveLength(64)
    for (const value of [']d2' + short + '\r\n', short.replace('\x1d', ''), '\x1d' + short,
      identity + '\x1d91key!\x1d92' + 'Z'.repeat(44), identity + '91key!92' + 'a'.repeat(44)]) {
      expect(parseUnfCode(value)).toEqual(expected)
    }
    expect(parseUnfCode(short.replace('xyz', 'XYZ'))).not.toEqual(expected)
  })
  it('rejects invalid GTINs, truncated codes, unknown country and embedded controls', () => {
    for (const value of [gtin, identity, short.slice(0,-1), short + '1', short.replace(gtin,'00000000000000'),
      short.replace(gtin, '04006381333932'), short.replace('5ABC','9ABC'), short.replace('ABC','A\tC')]) {
      expect(parseUnfCode(value)).toBeNull()
    }
  })
})
