import { createServer, type Server, type Socket } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sendCustomerOrderPaidEmail, sendNewOrderNotification, type NewOrderEmailPayload } from './email'

// Opt-in loopback SMTP only: never use configured production credentials or send external mail.
describe.runIf(process.env.EMAIL_SMTP_TESTS === '1')('order email over real SMTP', () => {
  let server: Server
  const sockets = new Set<Socket>()
  const messages: { recipients: string[]; content: string }[] = []
  const payload: NewOrderEmailPayload = {
    orderId: 'smtp-test-order', orderNumber: 123, total: 1050, shippingCost: 50,
    items: [{ title: 'Тестовый товар', quantity: 1, price: 1000 }],
    shipping: { fullName: 'Тестовый покупатель', phone: '+79990000000', email: 'customer@example.test',
      address: 'Тестовый адрес', city: 'Москва', zipCode: '', country: 'Россия' },
    deliveryMethod: 'ycp_courier', brandId: 'inner',
  }

  beforeAll(async () => {
    server = createServer(socket => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      socket.on('error', () => {})
      socket.setEncoding('utf8')
      socket.write('220 localhost test SMTP\r\n')
      let pending = ''
      let dataMode = false
      let recipients: string[] = []
      let lines: string[] = []
      socket.on('data', chunk => {
        pending += chunk
        let end: number
        while ((end = pending.indexOf('\r\n')) !== -1) {
          const line = pending.slice(0, end)
          pending = pending.slice(end + 2)
          if (dataMode) {
            if (line === '.') {
              messages.push({ recipients: [...recipients], content: lines.join('\r\n') })
              dataMode = false
              socket.write('250 2.0.0 accepted\r\n')
            } else lines.push(line.replace(/^\.\./, '.'))
          } else if (/^(EHLO|HELO) /i.test(line)) socket.write('250 localhost\r\n')
          else if (/^MAIL FROM:/i.test(line)) {
            recipients = []; lines = []
            socket.write('250 2.1.0 sender accepted\r\n')
          } else if (/^RCPT TO:/i.test(line)) {
            if (line.includes('blocked@example.test')) socket.write('550 5.1.1 recipient rejected\r\n')
            else { recipients.push(line); socket.write('250 2.1.5 recipient accepted\r\n') }
          } else if (line === 'DATA') { dataMode = true; socket.write('354 end with dot\r\n') }
          else if (line === 'QUIT') socket.end('221 bye\r\n')
          else socket.write('250 OK\r\n')
        }
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Test SMTP port was not allocated')
    vi.stubEnv('SMTP_HOST', '127.0.0.1')
    vi.stubEnv('SMTP_PORT', String(address.port))
    vi.stubEnv('SMTP_SECURE', 'false')
    vi.stubEnv('SMTP_USER', '')
    vi.stubEnv('SMTP_PASS', '')
    vi.stubEnv('SMTP_SERVERNAME', 'localhost')
  })

  beforeEach(() => { messages.length = 0 })
  afterAll(async () => {
    for (const socket of sockets) socket.destroy()
    if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    vi.unstubAllEnvs()
  })

  it('delivers the application paid-order email with multipart MIME to the intended recipient', async () => {
    expect(await sendCustomerOrderPaidEmail('customer@example.test', 'Тестовый покупатель', payload)).toEqual({ ok: true })
    expect(messages).toHaveLength(1)
    expect(messages[0].recipients).toEqual(['RCPT TO:<customer@example.test>'])
    expect(messages[0].content).toContain('Content-Type: multipart/alternative')
    expect(messages[0].content).toContain('Content-Type: text/plain; charset=utf-8')
    expect(messages[0].content).toContain('Content-Type: text/html; charset=utf-8')
  })

  it('reports a real partial SMTP rejection without claiming all recipients received the order', async () => {
    const result = await sendNewOrderNotification(['admin@example.test', 'blocked@example.test'], payload)
    expect(result).toMatchObject({ ok: false })
    expect(result.error).toContain('blocked@example.test')
    expect(messages).toHaveLength(1)
    expect(messages[0].recipients).toEqual(['RCPT TO:<admin@example.test>'])
  })
})
