#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

function gitRaw(...args) {
  return execFileSync('git', args, { encoding: 'utf8' })
}
function git(...args) {
  return gitRaw(...args).trim()
}

const baseRef = process.env.GITHUB_BASE_REF || process.env.PREFLIGHT_BASE || 'develop'
const headRef = process.env.GITHUB_HEAD_REF || process.env.PREFLIGHT_HEAD || git('branch', '--show-current')
const expectedSha = process.env.GITHUB_SHA || git('rev-parse', 'HEAD')
const actualSha = git('rev-parse', 'HEAD')

const errors = []

if (expectedSha !== actualSha) errors.push(`SHA inesperado: checkout=${actualSha}, esperado=${expectedSha}`)

// Exceção de release seletivo, válida SOMENTE para a PR #430.
// A PR deve nascer de main, manter o nome aprovado e alterar apenas os três
// caminhos explicitamente permitidos. A identificação vem do evento do GitHub,
// não de dados informados pelo autor no corpo da PR.
let release430 = false
try {
  const event = process.env.GITHUB_EVENT_PATH
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
    : null
  release430 = (
    process.env.GITHUB_EVENT_NAME === 'pull_request' &&
    event?.number === 430 &&
    event?.pull_request?.base?.ref === 'main' &&
    event?.pull_request?.head?.ref === 'release/pr429-pontos-filtros-main-20261030' &&
    baseRef === 'main' &&
    headRef === 'release/pr429-pontos-filtros-main-20261030'
  )
} catch {
  // Falha fechada quando o evento não puder ser validado.
}
// Exceção de produção estritamente vinculada à PR seletiva #469.
// Não libera qualquer outra branch, repositório ou evento; o diff completo
// deve corresponder exatamente à lista fechada abaixo.
const release469Paths = new Set([
  'apps/web/src/components/convocacoes/ConvocacaoFuncoesModal.tsx',
  'apps/web/src/components/eventos/EventosView.tsx',
  'apps/web/src/components/portaria/PortariaOperadorTemporarioView.tsx',
  'apps/worker/src/routes/agenda.ts',
  'apps/worker/src/routes/eventos.ts',
  'apps/worker/src/routes/portaria-operador-publica.ts',
  'apps/worker/src/routes/vinculos_funcionais.ts',
  'apps/worker/src/test/agenda.spec.ts',
  'apps/worker/src/test/eventos.spec.ts',
  'apps/worker/src/test/membros.spec.ts',
  'apps/worker/src/test/portaria-operador-temporario.spec.ts',
  'scripts/preflight.mjs',
  'scripts/preflight.test.mjs',
])
let release469 = false
try {
  const event = process.env.GITHUB_EVENT_PATH
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
    : null
  const pr = event?.pull_request
  release469 = (
    process.env.GITHUB_EVENT_NAME === 'pull_request' &&
    Number(event?.number) === 469 &&
    Number(pr?.number) === 469 &&
    process.env.GITHUB_REPOSITORY === 'AlfredPennywhorth/piedade-agenda-regional' &&
    pr?.base?.repo?.full_name === process.env.GITHUB_REPOSITORY &&
    pr?.head?.repo?.full_name === process.env.GITHUB_REPOSITORY &&
    pr?.base?.ref === 'main' &&
    pr?.head?.ref === 'release/selective-fixes-pa-portaria-20261104' &&
    baseRef === 'main' &&
    headRef === 'release/selective-fixes-pa-portaria-20261104'
  )
} catch {
  // Falha fechada para evento ausente, inválido ou origem incorreta.
}
// Exceção pontual de UX para a PR #475 (origem Beta #474).
// Valida identidade fornecida pelo evento do GitHub e exige diff exato,
// incluindo os arquivos que mantêm este gate; nenhuma migração/LGPD é liberada.
const release475Paths = new Set([
  'apps/web/src/components/agenda/EventoDetalhe.tsx',
  'apps/web/src/test/agenda.test.tsx',
  'scripts/preflight.mjs',
  'scripts/preflight.test.mjs',
])
let release475 = false
try {
  const event = process.env.GITHUB_EVENT_PATH
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
    : null
  const pr = event?.pull_request
  release475 = (
    process.env.GITHUB_EVENT_NAME === 'pull_request' &&
    Number(event?.number) === 475 &&
    Number(pr?.number) === 475 &&
    process.env.GITHUB_REPOSITORY === 'AlfredPennywhorth/piedade-agenda-regional' &&
    pr?.base?.repo?.full_name === process.env.GITHUB_REPOSITORY &&
    pr?.head?.repo?.full_name === process.env.GITHUB_REPOSITORY &&
    pr?.base?.ref === 'main' &&
    pr?.head?.ref === 'release/ux-evento-detalhe-474-20261106' &&
    baseRef === 'main' &&
    headRef === 'release/ux-evento-detalhe-474-20261106'
  )
} catch {
  // Falha fechada em evento ausente, inválido ou adulterado.
}

// Exceção de emergência estritamente vinculada à PR #482.
// Release seletiva PA-414: apenas código Worker/QA e workflow code-only.
// Não aceita novas migrações, LGPD, outros repositórios/branches ou diff parcial.
const release482Paths = new Set([
  '.github/workflows/deploy-worker-production-code-only.yml',
  'apps/worker/src/routes/agenda.ts',
  'apps/worker/src/routes/checkin.ts',
  'apps/worker/src/routes/convocacoes.ts',
  'apps/worker/src/routes/portaria-operador-publica.ts',
  'apps/worker/src/routes/portaria.ts',
  'apps/worker/src/routes/relatorios.ts',
  'apps/worker/src/routes/rsvp.ts',
  'apps/worker/src/services/elegibilidade-portaria-pa.ts',
  'apps/worker/src/services/portaria-fechamento.ts',
  'apps/worker/src/services/projecao-convocacao-pa.ts',
  'apps/worker/src/test/agenda.spec.ts',
  'apps/worker/src/test/checkin.spec.ts',
  'apps/worker/src/test/portaria-operador-temporario.spec.ts',
  'apps/worker/src/test/projecoes-pa-legado.spec.ts',
  'apps/worker/src/test/rsvp.spec.ts',
  'scripts/preflight.mjs',
  'scripts/preflight.test.mjs',
])
let release482 = false
try {
  const event = process.env.GITHUB_EVENT_PATH
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) : null
  const pr = event?.pull_request
  release482 = (
    process.env.GITHUB_EVENT_NAME === 'pull_request' &&
    Number(event?.number) === 482 &&
    Number(pr?.number) === 482 &&
    process.env.GITHUB_REPOSITORY === 'AlfredPennywhorth/piedade-agenda-regional' &&
    pr?.base?.repo?.full_name === process.env.GITHUB_REPOSITORY &&
    pr?.head?.repo?.full_name === process.env.GITHUB_REPOSITORY &&
    pr?.base?.ref === 'main' &&
    pr?.head?.ref === 'release/414-pa-operacional-sem-lgpd-20261106' &&
    baseRef === 'main' &&
    headRef === 'release/414-pa-operacional-sem-lgpd-20261106'
  )
} catch {
  // Falha fechada quando identidade ou evento não puderem ser validados.
}


// Exceção estrita para PR #499: backport seletivo da issue #494 diretamente
// de main. Escopo imutável: 40 arquivos do porte auditado mais este gate e
// seus testes. Evento GitHub, repositório, branches e diff exato obrigatórios.
const release499Paths = new Set([
  'apps/web/src/test/convocacoes.test.tsx',
  'apps/web/src/test/eventos.test.tsx',
  'apps/web/src/test/portaria.test.tsx',
  'apps/web/src/test/series.test.tsx',
  'apps/worker/package.json',
  'apps/worker/src/routes/administracoes.ts',
  'apps/worker/src/routes/agenda.ts',
  'apps/worker/src/routes/casas.ts',
  'apps/worker/src/routes/checkin.ts',
  'apps/worker/src/routes/convocacoes.ts',
  'apps/worker/src/routes/espacos-locais.ts',
  'apps/worker/src/routes/evento-refeicoes.ts',
  'apps/worker/src/routes/eventos.ts',
  'apps/worker/src/routes/funcoes.ts',
  'apps/worker/src/routes/grupos_trabalho.ts',
  'apps/worker/src/routes/locais.ts',
  'apps/worker/src/routes/membros.ts',
  'apps/worker/src/routes/portaria-operador-publica.ts',
  'apps/worker/src/routes/portaria-publica.ts',
  'apps/worker/src/routes/portaria.ts',
  'apps/worker/src/routes/regionais.ts',
  'apps/worker/src/routes/rsvp.ts',
  'apps/worker/src/routes/series-recorrencia.ts',
  'apps/worker/src/routes/setores.ts',
  'apps/worker/src/routes/vinculos_funcionais.ts',
  'apps/worker/src/security/database-errors.ts',
  'apps/worker/src/test/database-errors.spec.ts',
  'apps/worker/src/test/funcoes.spec.ts',
  'apps/worker/src/test/rsvp.spec.ts',
  'apps/worker/src/test/series-recorrencia.spec.ts',
  'package.json',
  'packages/shared/package.json',
  'packages/shared/src/schemas/espacos-locais.ts',
  'packages/shared/src/schemas/eventos.ts',
  'packages/shared/src/schemas/funcoes.ts',
  'packages/shared/src/schemas/institucional.ts',
  'packages/shared/src/schemas/membros.ts',
  'packages/shared/src/schemas/series.ts',
  'packages/shared/src/test/partial-update-defaults.spec.ts',
  'pnpm-lock.yaml',
  'scripts/preflight.mjs',
  'scripts/preflight.test.mjs',
])
const release499Repo = 'AlfredPennywhorth/piedade-agenda-regional'
const release499Head = 'release/security-494-main-20261217'
let release499 = false
try {
  const event = process.env.GITHUB_EVENT_PATH
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
    : null
  const pr = event?.pull_request
  release499 = (
    process.env.GITHUB_EVENT_NAME === 'pull_request' &&
    Number(event?.number) === 499 &&
    Number(pr?.number) === 499 &&
    process.env.GITHUB_REPOSITORY === release499Repo &&
    pr?.base?.repo?.full_name === release499Repo &&
    pr?.head?.repo?.full_name === release499Repo &&
    pr?.base?.ref === 'main' &&
    pr?.head?.ref === release499Head &&
    baseRef === 'main' &&
    headRef === release499Head
  )
} catch {
  // Evento ilegível ou identidade incompleta nunca libera a exceção.
}

if (baseRef === 'main' && headRef !== 'develop' && !release430 && !release469 && !release475 && !release482 && !release499) {
  errors.push(`PR para main deve partir de develop; head atual: ${headRef}`)
}
if (!['main', 'develop'].includes(baseRef)) {
  errors.push(`Base não suportada pelo fluxo canônico: ${baseRef}`)
}

let changed = []
let release499Sources = []
let diffAvailable = true
try {
  git('fetch', 'origin', baseRef, '--depth=50')
  if (release499) {
    // NUL delimita nomes sem perder espaços ou quebras de linha válidos.
    const rawPaths = gitRaw('diff', '--name-only', '-z', '--no-renames', `origin/${baseRef}...HEAD`)
    if (rawPaths && !rawPaths.endsWith('\0')) throw new Error('Lista de caminhos sem terminador NUL')
    changed = rawPaths ? rawPaths.slice(0, -1).split('\0') : []
    if (changed.some(path => !path)) throw new Error('Caminho vazio no diff NUL')
  } else {
    changed = git('diff', '--name-only', `origin/${baseRef}...HEAD`).split('\n').filter(Boolean)
  }
  if (release499) {
    // Read source and target for rename/copy (including unchanged copy sources).
    // NUL delimiters ensure filename whitespace cannot spoof status entries.
    const raw = gitRaw('diff', '--name-status', '-z', '--find-renames',
      '--find-copies', '--find-copies-harder', `origin/${baseRef}...HEAD`)
    const tokens = raw.split('\0')
    if (tokens.pop() !== '') throw new Error('Status diff sem terminador NUL')
    for (let i = 0; i < tokens.length;) {
      const status = tokens[i++]
      if (/^[RC][0-9]{1,3}$/.test(status)) {
        const source = tokens[i++]
        const target = tokens[i++]
        if (!source || !target) throw new Error('Rename/copy sem origem e destino')
        release499Sources.push({ source, target })
      } else if (/^[AMDTU]$/.test(status)) {
        if (!tokens[i++]) throw new Error('Entrada de diff sem caminho')
      } else {
        throw new Error('Status diff inesperado: ' + status)
      }
    }
  }
} catch {
  diffAvailable = false
  errors.push('Não foi possível calcular o diff remoto; o preflight falha fechado para não omitir impacto de deploy ou migration.')
}

if (release430) {
  const permitidos = new Set([
    'apps/web/src/components/pontos-atendimento/PontosAtendimentoView.tsx',
    'scripts/preflight.mjs',
    'docs/00-governanca/preflight-cross-audit.md',
  ])
  if (!diffAvailable || changed.length !== permitidos.size || changed.some(p => !permitidos.has(p))) {
    errors.push('PR #430: escopo fora dos três arquivos autorizados para release seletivo.')
  }
}

if (release469) {
  if (!diffAvailable || changed.length !== release469Paths.size ||
      changed.some(path => !release469Paths.has(path)) ||
      changed.some(path => path.startsWith('apps/worker/drizzle/') ||
        /lgpd|privacidade|termos/i.test(path))) {
    errors.push('PR #469: escopo divergente da lista fechada de arquivos permitidos (LGPD/migrations proibidas).')
  }
}

if (release475) {
  if (!diffAvailable || changed.length !== release475Paths.size ||
      changed.some(path => !release475Paths.has(path)) ||
      changed.some(path => path.startsWith('apps/worker/drizzle/') ||
        /lgpd|privacidade|termos/i.test(path))) {
    errors.push('PR #475: escopo divergente da lista fechada de arquivos permitidos (LGPD/migrations proibidas).')
  }
}

if (release482) {
  if (!diffAvailable || changed.length !== release482Paths.size ||
      changed.some(path => !release482Paths.has(path)) ||
      changed.some(path => path.startsWith('apps/worker/drizzle/') ||
        /lgpd|privacidade|termos/i.test(path))) {
    errors.push('PR #482: escopo divergente da lista fechada PA-414 (LGPD/migrations proibidas).')
  }
}


if (release499) {
  const isProhibited = path =>
    path.startsWith('apps/worker/drizzle/') ||
    /(^|\/)(?:migrations?|lgpd|privacidade|termos)(?:\/|[-_.]|$)/i.test(path)
  const prohibited = changed.some(isProhibited) ||
    release499Sources.some(({ source, target }) =>
      isProhibited(source) || isProhibited(target) ||
      !release499Paths.has(source) || !release499Paths.has(target))
  const actualPaths = new Set(changed)
  if (!diffAvailable || prohibited || actualPaths.size !== release499Paths.size ||
      changed.length !== release499Paths.size ||
      changed.some(path => !release499Paths.has(path))) {
    errors.push('PR #499: escopo divergente dos 42 caminhos permitidos (40 backport + preflight/testes; LGPD/migrations proibidas).')
  }
}

const workerChanged = !diffAvailable || changed.some(p => p.startsWith('apps/worker/') || p.startsWith('packages/shared/'))
const webChanged = !diffAvailable || changed.some(p => p.startsWith('apps/web/') || p.startsWith('packages/shared/'))
const migrationChanged = !diffAvailable || changed.some(p => p.startsWith('apps/worker/drizzle/'))

const requiredDeclarations = [
  ['.github/workflows/deploy-worker-production.yml', 'CLOUDFLARE_D1_DATABASE_ID'],
  ['.github/workflows/deploy-worker-production.yml', 'CLOUDFLARE_ACCOUNT_ID'],
  ['.github/workflows/deploy-worker-production.yml', 'CLOUDFLARE_API_TOKEN'],
  ['.github/workflows/deploy-worker-production.yml', 'PIN_PEPPER'],
  ['.github/workflows/deploy-worker-production.yml', 'MASTER_BOOTSTRAP_SECRET'],
  ['.github/workflows/deploy-pages-production.yml', 'PROD_API_URL'],
  ['.github/workflows/deploy-pages-production.yml', 'RELEASE_SHA'],
]
for (const [path, token] of requiredDeclarations) {
  if (!existsSync(path) || !readFileSync(path, 'utf8').includes(token)) {
    errors.push(`Declaração crítica ausente: ${token} em ${path}`)
  }
}

console.log('=== Preflight local ===')
console.log(`Base: ${baseRef}`)
console.log(`Head: ${headRef}`)
console.log(`SHA: ${actualSha}`)
console.log(`Arquivos alterados: ${changed.length}`)
console.log(`Worker requer deploy: ${workerChanged ? 'SIM' : 'não'}`)
console.log(`Web requer deploy: ${webChanged ? 'SIM' : 'não'}`)
console.log(`Migration alterada: ${migrationChanged ? 'SIM' : 'não'}`)

if (process.env.GITHUB_OUTPUT) {
  const fs = await import('node:fs')
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `worker_changed=${workerChanged}\nweb_changed=${webChanged}\nmigration_changed=${migrationChanged}\n`)
}

if (errors.length) {
  console.error('\nBloqueios:')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
