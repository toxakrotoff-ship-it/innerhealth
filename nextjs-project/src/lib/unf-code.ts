import { createHash } from 'node:crypto'

export function validGtin(gtin: string): boolean {
  return /^\d{14}$/.test(gtin) && gtin !== '00000000000000' &&
    [...gtin].reduce((sum, c, index) => sum + Number(c) * (index % 2 ? 1 : 3), 0) % 10 === 0
}

// Grocery AI 01 + 21, followed by 93 or 91 + 92. Keyboard scanners may drop GS.
const grocery = /^01(\d{14})21([1-5A-Ea-e][!-~]{12})\x1d?(?:93[!-~]{4}|91[!-~]{4}\x1d?92[!-~]{44})$/ // eslint-disable-line no-control-regex

export function parseUnfCode(input: string) {
  const normalized = input.replace(/^\]d2/i, '').replace(/^\x1d/, '').replace(/[\r\n]+$/, '') // eslint-disable-line no-control-regex
  const match = grocery.exec(normalized)
  if (!match || !validGtin(match[1])) return null
  const [, gtin, serial] = match
  // Different scanner prefixes, separators or verification blocks identify the same unit.
  const fingerprint = createHash('sha256').update(gtin + serial).digest('hex')
  return { gtin, fingerprint, tail: serial.slice(-4) }
}
