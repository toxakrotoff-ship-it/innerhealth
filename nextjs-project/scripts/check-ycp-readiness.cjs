// Read-only preflight; never prints token values or enables sales.
process.env.NODE_ENV ??= 'production'
process.env.DOTENV_CONFIG_QUIET = 'true'
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', moduleResolution: 'node', rootDir: process.cwd(), ignoreDeprecations: '6.0' } })
require('tsconfig-paths/register')
const { prisma } = require('../src/lib/prisma')
const { getYcpReadiness } = require('../src/services/ycp-readiness.service')
getYcpReadiness().then(report => {
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = report.readyForCabinetTest ? 0 : 1
}).catch(() => {
  console.error('YCP preflight failed. Check database access and server configuration.')
  process.exitCode = 1
}).finally(() => prisma.$disconnect())
