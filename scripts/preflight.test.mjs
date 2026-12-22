import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const script = resolve('scripts/preflight.mjs')
const required = {
  '.github/workflows/deploy-worker-production.yml': [
    'CLOUDFLARE_D1_DATABASE_ID', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN',
    'PIN_PEPPER', 'MASTER_BOOTSTRAP_SECRET',
  ],
  '.github/workflows/deploy-pages-production.yml': ['PROD_API_URL', 'RELEASE_SHA'],
}
const sha = 'a'.repeat(40)

function scenario({ base = 'develop', head = 'feature/x', actualSha = sha, expectedSha = sha, changes = [], syntheticChanges = changes, renameSource = null, copySource = null, statusFails = false, malformedStatus = false, malformedNames = false, statusTarget = null, mergeBase = '3f09717f7ff9e2ed93fd86b5d27280d488e13537', syntheticMergeBase = 'f'.repeat(40), fetchFails = false, diffFails = false, omitDeclaration, output = false, githubEvent = null, repository = null, eventName = 'pull_request', rawEvent = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agenda-preflight-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  // Stub only the external git process; the production preflight script runs unchanged.
  const stub = join(bin, 'git')
  writeFileSync(stub, [
    '#!/usr/bin/env node',
    'const args = process.argv.slice(2)',
    'const { appendFileSync } = require("node:fs")',
    'if (args[0] === "rev-parse") process.stdout.write(args[1] === "FETCH_HEAD" ? process.env.MOCK_FETCHED_HEAD : process.env.MOCK_ACTUAL_SHA)',
    'else if (args[0] === "fetch") {',
    '  if (process.env.MOCK_FETCH_FAIL === "true") process.exit(1)',
    '  if (args.includes(process.env.MOCK_RELEASE_HEAD_SHA) && !args.includes("--depth=250")) process.exit(7)',
    '}',
    'else if (args[0] === "merge-base") {',
    '  const sha = process.env.MOCK_RELEASE_HEAD_SHA',
    '  process.stdout.write(args[2] === sha ? process.env.MOCK_MERGE_BASE : process.env.MOCK_SYNTHETIC_MERGE_BASE)',
    '}',
    'else if (args[0] === "diff") {',
    '  if (process.env.MOCK_DIFF_FAIL === "true") process.exit(1)',
    '  const nameStatus = args[1] === "--name-status"',
    '  const nameOnly = args[1] === "--name-only"',
    '  const nul = args.includes("-z")',
    '  const noRenames = args.includes("--no-renames")',
    '  const range = "origin/" + process.env.MOCK_BASE + "..."',
    '  const diffHead = args.at(-1)',
    '  const realHead = range + process.env.MOCK_RELEASE_HEAD_SHA',
    '  const is501 = process.env.MOCK_HEAD === "release/sem-lgpd-importacao-20261221"',
    '  if (diffHead !== range + "HEAD" && !(is501 && diffHead === realHead)) process.exit(3)',
    '  appendFileSync(process.env.MOCK_DIFF_REFS, args[1] + " " + diffHead + "\\n")',
    '  const diffPaths = diffHead === realHead ? process.env.MOCK_CHANGED : process.env.MOCK_SYNTHETIC_CHANGED',
    '  if (nameStatus) {',
    '    if (!nul) process.exit(6)',
    '    if (process.env.MOCK_STATUS_FAIL === "true") process.exit(4)',
    '    if (process.env.MOCK_MALFORMED_STATUS === "true") { process.stdout.write("R100\\0only-one-path\\0"); process.exit(0) }',
    '    if (!args.includes("--find-copies-harder")) process.exit(5)',
    '    const paths = diffPaths.split("\\n").filter(Boolean)',
    '    const target = process.env.MOCK_STATUS_TARGET || "apps/worker/src/security/database-errors.ts"',
    '    for (const path of paths) {',
    '      if (path === target && process.env.MOCK_RENAME_SOURCE) process.stdout.write("R100\\0" + process.env.MOCK_RENAME_SOURCE + "\\0" + path + "\\0")',
    '      else if (path === target && process.env.MOCK_COPY_SOURCE) process.stdout.write("C100\\0" + process.env.MOCK_COPY_SOURCE + "\\0" + path + "\\0")',
    '      else process.stdout.write("M\\0" + path + "\\0")',
    '    }',
    '  } else if (nameOnly) {',
    '    if (noRenames && !nul) process.exit(6)',
    '    if (!noRenames && nul) process.exit(6)',
    '    const paths = diffPaths.split("\\n").filter(Boolean)',
    '    if (noRenames && process.env.MOCK_RENAME_SOURCE) paths.unshift(process.env.MOCK_RENAME_SOURCE)',
    '    const separator = nul ? "\\0" : "\\n"',
    '    process.stdout.write(paths.join(separator) + (paths.length ? separator : ""))',
    '    if (nul && process.env.MOCK_MALFORMED_NAMES === "true") process.stdout.write("trailing-without-NUL")',
    '  } else process.exit(3)',
    '}',
    'else if (args[0] === "branch") process.stdout.write(process.env.MOCK_HEAD)',
    'else process.exit(2)',
  ].join('\n') + '\n')
  chmodSync(stub, 0o755)
  for (const [name, declarations] of Object.entries(required)) {
    const path = join(dir, name)
    mkdirSync(resolve(path, '..'), { recursive: true })
    writeFileSync(path, declarations.filter(x => x !== omitDeclaration).join('\n'))
  }
  const diffRefsPath = join(dir, 'diff-refs')
  writeFileSync(diffRefsPath, '')
  const outputPath = join(dir, 'github-output')
  const eventPath = join(dir, 'github-event.json')
  if (githubEvent || rawEvent !== null) writeFileSync(eventPath, rawEvent ?? JSON.stringify(githubEvent))
  try {
    const env = {
      ...process.env,
      PATH: bin + ':' + process.env.PATH,
      GITHUB_BASE_REF: base,
      GITHUB_HEAD_REF: head,
      GITHUB_SHA: expectedSha,
      MOCK_ACTUAL_SHA: actualSha,
      MOCK_FETCH_FAIL: String(fetchFails),
      MOCK_DIFF_FAIL: String(diffFails),
      MOCK_BASE: base,
      MOCK_MERGE_BASE: mergeBase,
      MOCK_SYNTHETIC_MERGE_BASE: syntheticMergeBase,
      MOCK_RELEASE_HEAD_SHA: sha,
      MOCK_FETCHED_HEAD: sha,
      MOCK_RENAME_SOURCE: renameSource ?? '',
      MOCK_COPY_SOURCE: copySource ?? '',
      MOCK_STATUS_TARGET: statusTarget ?? '',
      MOCK_STATUS_FAIL: String(statusFails),
      MOCK_MALFORMED_NAMES: String(malformedNames),
      MOCK_MALFORMED_STATUS: String(malformedStatus),
      MOCK_CHANGED: changes.join('\n'),
      MOCK_SYNTHETIC_CHANGED: syntheticChanges.join('\n'),
      MOCK_DIFF_REFS: diffRefsPath,
      MOCK_HEAD: head,
    }
    if (githubEvent || rawEvent !== null) {
      env.GITHUB_EVENT_PATH = eventPath
      env.GITHUB_EVENT_NAME = eventName
    } else {
      delete env.GITHUB_EVENT_PATH
      delete env.GITHUB_EVENT_NAME
    }
    if (repository) env.GITHUB_REPOSITORY = repository
    else delete env.GITHUB_REPOSITORY
    delete env.PREFLIGHT_BASE
    delete env.PREFLIGHT_HEAD
    delete env.GITHUB_OUTPUT
    if (output) env.GITHUB_OUTPUT = outputPath
    const result = spawnSync(process.execPath, [script], { cwd: dir, env, encoding: 'utf8' })
    return {
      status: result.status,
      diffRefs: readFileSync(diffRefsPath, 'utf8').split('\n').filter(Boolean),
      log: (result.stdout || '') + (result.stderr || ''),
      outputs: output ? readFileSync(outputPath, 'utf8') : '',
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('develop -> main is allowed by branch policy', () => {
  const r = scenario({ base: 'main', head: 'develop' })
  assert.equal(r.status, 0, r.log)
})
test('temporary release branch -> main is blocked', () => {
  const r = scenario({ base: 'main', head: 'release/reconcile' })
  assert.equal(r.status, 1)
  assert.match(r.log, /PR para main deve partir de develop/)
})
test('feature branch -> develop is allowed', () => {
  const r = scenario()
  assert.equal(r.status, 0, r.log)
})
test('unsupported base is blocked', () => {
  const r = scenario({ base: 'other' })
  assert.equal(r.status, 1)
  assert.match(r.log, /Base não suportada/)
})
test('checkout SHA differs from expected SHA', () => {
  const r = scenario({ expectedSha: 'b'.repeat(40) })
  assert.equal(r.status, 1)
  assert.match(r.log, /SHA inesperado/)
})
test('remote diff errors fail closed', () => {
  const r = scenario({ fetchFails: true, output: true })
  assert.equal(r.status, 1)
  assert.match(r.log, /Não foi possível calcular o diff remoto/)
  assert.match(r.outputs, /worker_changed=true/)
  assert.match(r.outputs, /web_changed=true/)
  assert.match(r.outputs, /migration_changed=true/)
})
test('remote diff errors fail closed after successful fetch', () => {
  const r = scenario({ diffFails: true, output: true })
  assert.equal(r.status, 1)
  assert.match(r.log, /Não foi possível calcular o diff remoto/)
  assert.match(r.outputs, /worker_changed=true/)
  assert.match(r.outputs, /web_changed=true/)
  assert.match(r.outputs, /migration_changed=true/)
})
test('missing critical declaration blocks promotion', () => {
  const r = scenario({ omitDeclaration: 'PIN_PEPPER' })
  assert.equal(r.status, 1)
  assert.match(r.log, /Declaração crítica ausente: PIN_PEPPER/)
})
test('frontend, worker, shared and migration impact is accurate', () => {
  for (const [changes, expected] of [
    [['docs/README.md'], 'worker_changed=false\nweb_changed=false\nmigration_changed=false'],
    [['apps/web/src/App.tsx'], 'worker_changed=false\nweb_changed=true\nmigration_changed=false'],
    [['apps/worker/src/index.ts'], 'worker_changed=true\nweb_changed=false\nmigration_changed=false'],
    [['packages/shared/src/index.ts'], 'worker_changed=true\nweb_changed=true\nmigration_changed=false'],
    [['apps/worker/drizzle/0001.sql'], 'worker_changed=true\nweb_changed=false\nmigration_changed=true'],
  ]) {
    const r = scenario({ changes, output: true })
    assert.equal(r.status, 0, r.log)
    assert.equal(r.outputs.trim(), expected, r.outputs)
  }
})


const release469Paths = [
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
]
const release469Repo = 'AlfredPennywhorth/piedade-agenda-regional'
const release469Head = 'release/selective-fixes-pa-portaria-20261104'
function release469Event(overrides = {}) {
  return {
    number: 469,
    pull_request: {
      number: 469,
      base: { ref: 'main', repo: { full_name: release469Repo } },
      head: { ref: release469Head, repo: { full_name: release469Repo } },
    },
    ...overrides,
  }
}
function release469Scenario(overrides = {}) {
  return scenario({
    base: 'main',
    head: release469Head,
    changes: release469Paths,
    githubEvent: release469Event(),
    repository: release469Repo,
    ...overrides,
  })
}
test('release #469: somente PR, repositório, branch e arquivos aprovados passam', () => {
  const r = release469Scenario({ output: true })
  assert.equal(r.status, 0, r.log)
  assert.match(r.outputs, /worker_changed=true/)
  assert.match(r.outputs, /web_changed=true/)
  assert.match(r.outputs, /migration_changed=false/)
})
test('release #469: qualquer arquivo extra ou substituição é bloqueado', () => {
  for (const changes of [
    [...release469Paths, 'apps/worker/drizzle/0053_lgpd.sql'],
    [...release469Paths, 'apps/web/src/components/lgpd/LgpdPrimeiroAcessoGate.tsx'],
    [...release469Paths.slice(1), 'apps/web/src/App.tsx'],
    release469Paths.slice(1),
  ]) {
    const r = release469Scenario({ changes })
    assert.equal(r.status, 1, r.log)
    assert.match(r.log, /PR #469: escopo divergente/)
  }
})
test('release #469: identidade e metadados inválidos falham pela política de branch', () => {
  const pr = release469Event().pull_request
  const cases = [
    { repository: 'outro/ambiente' },
    { githubEvent: release469Event({ number: 470 }) },
    { githubEvent: release469Event({ pull_request: { ...pr, number: 470 } }) },
    { githubEvent: release469Event({ pull_request: { ...pr, head: { ref: 'develop', repo: { full_name: release469Repo } } } }) },
    { githubEvent: release469Event({ pull_request: { ...pr, head: { ref: release469Head, repo: { full_name: 'outra/conta' } } } }) },
    { githubEvent: release469Event({ pull_request: { ...pr, base: { ref: 'main', repo: { full_name: 'outra/conta' } } } }) },
    { githubEvent: release469Event({ pull_request: { ...pr, base: { ref: 'develop', repo: { full_name: release469Repo } } } }) },
    { githubEvent: null },
    { head: 'release/falsa-469' },
    { eventName: 'workflow_dispatch' },
    { rawEvent: '{ invalid json' },
  ]
  for (const options of cases) {
    const result = release469Scenario(options)
    assert.equal(result.status, 1, JSON.stringify(options) + '\\n' + result.log)
    assert.match(result.log, /PR para main deve partir de develop/, JSON.stringify(options))
  }
})

test('release #469: falha em SHA, diff ou declaração essencial continua bloqueando', () => {
  for (const options of [
    { expectedSha: 'b'.repeat(40) },
    { diffFails: true },
    { fetchFails: true },
    { omitDeclaration: 'PIN_PEPPER' },
  ]) {
    const r = release469Scenario(options)
    assert.equal(r.status, 1, JSON.stringify(options) + '\n' + r.log)
  }
})

const release475Repo = 'AlfredPennywhorth/piedade-agenda-regional'
const release475Head = 'release/ux-evento-detalhe-474-20261106'
const release475Paths = [
  'apps/web/src/components/agenda/EventoDetalhe.tsx',
  'apps/web/src/test/agenda.test.tsx',
  'scripts/preflight.mjs',
  'scripts/preflight.test.mjs',
]
function release475Event(overrides = {}) {
  return {
    number: 475,
    pull_request: {
      number: 475,
      base: { ref: 'main', repo: { full_name: release475Repo } },
      head: { ref: release475Head, repo: { full_name: release475Repo } },
    },
    ...overrides,
  }
}
function release475Scenario(overrides = {}) {
  return scenario({
    base: 'main',
    head: release475Head,
    changes: release475Paths,
    githubEvent: release475Event(),
    repository: release475Repo,
    ...overrides,
  })
}

test('release #475: só o evento oficial, escopo fechado e integridade passam', () => {
  const r = release475Scenario({ output: true })
  assert.equal(r.status, 0, r.log)
  assert.match(r.outputs, /worker_changed=false/)
  assert.match(r.outputs, /web_changed=true/)
  assert.match(r.outputs, /migration_changed=false/)
})

test('release #475: arquivo extra, migração, LGPD ou escopo parcial são bloqueados', () => {
  for (const changes of [
    [...release475Paths, 'apps/worker/drizzle/0053_lgpd_ciencias_primeiro_acesso.sql'],
    [...release475Paths, 'apps/web/src/components/lgpd/LgpdPrimeiroAcessoGate.tsx'],
    [...release475Paths.slice(1), 'apps/web/src/App.tsx'],
    release475Paths.slice(1),
  ]) {
    const r = release475Scenario({ changes })
    assert.equal(r.status, 1, r.log)
    assert.match(r.log, /PR #475: escopo divergente/)
  }
})

test('release #475: identidade, origem e evento falsos não autorizam main', () => {
  const pr = release475Event().pull_request
  const cases = [
    { repository: 'outro/ambiente' },
    { githubEvent: release475Event({ number: 476 }) },
    { githubEvent: release475Event({ pull_request: { ...pr, number: 476 } }) },
    { githubEvent: release475Event({ pull_request: { ...pr, base: { ref: 'main', repo: { full_name: 'outro/ambiente' } } } }) },
    { githubEvent: release475Event({ pull_request: { ...pr, head: { ref: release475Head, repo: { full_name: 'outro/ambiente' } } } }) },
    { githubEvent: release475Event({ pull_request: { ...pr, base: { ref: 'develop', repo: { full_name: release475Repo } } } }) },
    { githubEvent: release475Event({ pull_request: { ...pr, head: { ref: 'develop', repo: { full_name: release475Repo } } } }) },
    { githubEvent: null },
    { head: 'release/falsa-475' },
    { eventName: 'workflow_dispatch' },
    { rawEvent: '{ invalid json' },
  ]
  for (const options of cases) {
    const r = release475Scenario(options)
    assert.equal(r.status, 1, JSON.stringify(options) + '\\n' + r.log)
    assert.match(r.log, /PR para main deve partir de develop/, JSON.stringify(options))
  }
})

test('release #475: SHA incorreto, diff indisponível e declarações ausentes bloqueiam', () => {
  for (const options of [
    { expectedSha: 'b'.repeat(40) },
    { diffFails: true },
    { fetchFails: true },
    { omitDeclaration: 'PROD_API_URL' },
  ]) {
    const r = release475Scenario(options)
    assert.equal(r.status, 1, JSON.stringify(options) + '\\n' + r.log)
  }
})


const release482Repo = 'AlfredPennywhorth/piedade-agenda-regional'
const release482Head = 'release/414-pa-operacional-sem-lgpd-20261106'
const release482Paths = [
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
]
function release482Event(overrides = {}) {
  return {
    number: 482,
    pull_request: {
      number: 482,
      base: { ref: 'main', repo: { full_name: release482Repo } },
      head: { ref: release482Head, repo: { full_name: release482Repo } },
    },
    ...overrides,
  }
}
function release482Scenario(overrides = {}) {
  return scenario({
    base: 'main',
    head: release482Head,
    changes: release482Paths,
    githubEvent: release482Event(),
    repository: release482Repo,
    ...overrides,
  })
}
test('release #482: apenas identidade oficial e escopo fechado do Worker são aceitos', () => {
  const r = release482Scenario({ output: true })
  assert.equal(r.status, 0, r.log)
  assert.match(r.outputs, /worker_changed=true/)
  assert.match(r.outputs, /web_changed=false/)
  assert.match(r.outputs, /migration_changed=false/)
})
test('release #482: LGPD, migration, arquivo extra, substituição ou ausência são bloqueados', () => {
  for (const changes of [
    [...release482Paths, 'apps/worker/drizzle/0053_lgpd_ciencias_primeiro_acesso.sql'],
    [...release482Paths, 'apps/web/src/components/lgpd/LgpdPrimeiroAcessoGate.tsx'],
    [...release482Paths.slice(1), 'apps/web/src/App.tsx'],
    release482Paths.slice(1),
  ]) {
    const r = release482Scenario({ changes })
    assert.equal(r.status, 1, r.log)
    assert.match(r.log, /PR #482: escopo divergente/)
  }
})
test('release #482: identidade, origem e evento não podem falsificar autorização', () => {
  const pr = release482Event().pull_request
  for (const options of [
    { repository: 'outro/ambiente' },
    { githubEvent: release482Event({ number: 483 }) },
    { githubEvent: release482Event({ pull_request: { ...pr, number: 483 } }) },
    { githubEvent: release482Event({ pull_request: { ...pr, head: { ref: release482Head, repo: { full_name: 'outro/ambiente' } } } }) },
    { githubEvent: release482Event({ pull_request: { ...pr, base: { ref: 'develop', repo: { full_name: release482Repo } } } }) },
    { githubEvent: null },
    { eventName: 'workflow_dispatch' },
    { rawEvent: '{ invalid json' },
    { head: 'release/falsa-482' },
  ]) {
    const r = release482Scenario(options)
    assert.equal(r.status, 1, JSON.stringify(options) + '\\n' + r.log)
    assert.match(r.log, /PR para main deve partir de develop/)
  }
})
test('release #482: SHA, leitura do diff e declarações indispensáveis falham fechados', () => {
  for (const options of [
    { expectedSha: 'b'.repeat(40) },
    { diffFails: true },
    { fetchFails: true },
    { omitDeclaration: 'PIN_PEPPER' },
  ]) {
    const r = release482Scenario(options)
    assert.equal(r.status, 1, JSON.stringify(options) + '\\n' + r.log)
  }
})


const release499Repo = 'AlfredPennywhorth/piedade-agenda-regional'
const release499Head = 'release/security-494-main-20261217'
const release499Paths = [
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
]
function release499Event(overrides = {}) {
  return {
    number: 499,
    pull_request: {
      number: 499,
      base: { ref: 'main', repo: { full_name: release499Repo } },
      head: { ref: release499Head, repo: { full_name: release499Repo } },
    },
    ...overrides,
  }
}
function release499Scenario(overrides = {}) {
  return scenario({
    base: 'main',
    head: release499Head,
    changes: release499Paths,
    githubEvent: release499Event(),
    repository: release499Repo,
    ...overrides,
  })
}

test('release #499: evento oficial, base main, lista exata de 42 caminhos e impacto preservado', () => {
  const r = release499Scenario({ output: true })
  assert.equal(r.status, 0, r.log)
  assert.match(r.outputs, /worker_changed=true/)
  assert.match(r.outputs, /web_changed=true/)
  assert.match(r.outputs, /migration_changed=false/)
})
test('release #499: rename de migration para destino permitido bloqueia e registra impacto', () => {
  // O destino já está entre os 42 caminhos. Sem --no-renames, a origem desaparece.
  assert.ok(release499Paths.includes('apps/worker/src/security/database-errors.ts'))
  const r = release499Scenario({ renameSource: 'apps/worker/drizzle/0000.sql', output: true })
  assert.equal(r.status, 1, r.log)
  assert.match(r.log, /Arquivos alterados: 43/)
  assert.match(r.log, /PR #499: escopo divergente/)
  assert.match(r.outputs, /migration_changed=true/)
})

test('release #499: arquivo extra, arquivo trocado, escopo parcial e duplicado sao bloqueados', () => {
  const choices = [
    [...release499Paths, 'apps/worker/src/routes/relatorios.ts'],
    [...release499Paths.slice(1), 'apps/web/src/App.tsx'],
    release499Paths.slice(1),
    [...release499Paths, release499Paths[0]],
  ]
  for (const changes of choices) {
    const r = release499Scenario({ changes })
    assert.equal(r.status, 1, r.log)
    assert.match(r.log, /PR #499: escopo divergente/)
  }
})
test('release #499: caminhos de migration e LGPD bloqueados mesmo com identidade correta', () => {
  for (const forbidden of [
    'apps/worker/drizzle/0053_migrate.sql',
    'apps/web/src/components/lgpd/LgpdPrimeiroAcessoGate.tsx',
    'apps/worker/src/routes/privacidade.ts',
    'apps/worker/migrations/0054.sql',
    'docs/termos-privacidade.md',
  ]) {
    const r = release499Scenario({ changes: [...release499Paths.slice(1), forbidden] })
    assert.equal(r.status, 1, r.log)
    assert.match(r.log, /PR #499: escopo divergente/)
  }
})
test('release #499: outro numero, outro evento, outro repo ou branch falham fechados', () => {
  const pr = release499Event().pull_request
  const cases = [
    { repository: 'outro/repo' },
    { githubEvent: release499Event({ number: 500 }) },
    { githubEvent: release499Event({ pull_request: { ...pr, number: 500 } }) },
    { githubEvent: release499Event({ pull_request: { ...pr, base: { ref: 'develop', repo: { full_name: release499Repo } } } }) },
    { githubEvent: release499Event({ pull_request: { ...pr, head: { ref: 'release/outra', repo: { full_name: release499Repo } } } }) },
    { githubEvent: release499Event({ pull_request: { ...pr, head: { ref: release499Head, repo: { full_name: 'outro/repo' } } } }) },
    { githubEvent: release499Event({ pull_request: { ...pr, base: { ref: 'main', repo: { full_name: 'outro/repo' } } } }) },
    { head: 'release/qualquer-outra-branch' },
    { eventName: 'workflow_dispatch' },
    { rawEvent: '{invalid' },
    { githubEvent: null },
  ]
  for (const options of cases) {
    const r = release499Scenario(options)
    assert.equal(r.status, 1, JSON.stringify(options) + '\\n' + r.log)
    assert.match(r.log, /PR para main deve partir de develop/)
  }
})
test('release #499: SHA, fetch/diff e declaracoes criticas continuam bloqueantes', () => {
  for (const options of [
    { expectedSha: 'b'.repeat(40) },
    { fetchFails: true },
    { diffFails: true },
    { omitDeclaration: 'PIN_PEPPER' },
    { omitDeclaration: 'PROD_API_URL' },
  ]) {
    const r = release499Scenario(options)
    assert.equal(r.status, 1, JSON.stringify(options) + '\\n' + r.log)
  }
})


test('release #499: rename de origem fora da lista fechada e copia de migration nao passam', () => {
  const cases = [
    { renameSource: 'apps/worker/src/routes/relatorios.ts' },
    { copySource: 'apps/worker/drizzle/0000.sql' },
    { copySource: 'apps/web/src/components/lgpd/Termos.tsx' },
    { copySource: 'apps/worker/src/routes/relatorios.ts' },
  ]
  for (const options of cases) {
    const r = release499Scenario(options)
    assert.equal(r.status, 1, JSON.stringify(options) + '\n' + r.log)
    assert.match(r.log, /PR #499: escopo divergente/)
  }
})
test('release #499: status renames/copies ausente ou malformado falha fechado', () => {
  for (const options of [{ statusFails: true }, { malformedStatus: true }]) {
    const r = release499Scenario(options)
    assert.equal(r.status, 1, JSON.stringify(options) + '\n' + r.log)
    assert.match(r.log, /Não foi possível calcular o diff remoto/)
  }
})


test('release #499: nome com espaco final ou inicial nao e normalizado para permitidos', () => {
  for (const invalidName of ['scripts/preflight.test.mjs ', ' scripts/preflight.test.mjs']) {
    const changes = release499Paths.map(path => path === 'scripts/preflight.test.mjs' ? invalidName : path)
    const r = release499Scenario({ changes })
    assert.equal(r.status, 1, r.log)
    assert.match(r.log, /PR #499: escopo divergente/)
  }
})
test('release #499: lista --name-only -z sem NUL final falha fechada', () => {
  const r = release499Scenario({ malformedNames: true })
  assert.equal(r.status, 1, r.log)
  assert.match(r.log, /Não foi possível calcular o diff remoto/)
})

const release501Repo = 'AlfredPennywhorth/piedade-agenda-regional'
const release501Head = 'release/sem-lgpd-importacao-20261221'
const release501Paths = [
  'apps/web/package.json',
  'apps/web/src/components/agenda/EventCard.tsx',
  'apps/web/src/components/agenda/EventoDetalhe.tsx',
  'apps/web/src/components/agenda/types.ts',
  'apps/web/src/components/convocacoes/ConvocacaoFuncoesModal.tsx',
  'apps/web/src/components/convocacoes/ConvocacoesView.tsx',
  'apps/web/src/components/eventos/EventosView.tsx',
  'apps/web/src/components/eventos/ImportacaoAgenda2027.tsx',
  'apps/web/src/components/series/SerieFormModal.tsx',
  'apps/web/src/components/series/SeriesView.tsx',
  'apps/web/src/services/fixtures/01_agenda_anual_ficticia.json',
  'apps/web/src/services/importacao-agenda-xlsx.test.ts',
  'apps/web/src/services/importacao-agenda-xlsx.ts',
  'apps/web/src/test/convocacoes.test.tsx',
  'apps/web/src/test/eventos.test.tsx',
  'apps/web/src/test/importacao-agenda-interface.test.tsx',
  'apps/web/src/test/notificacoes.test.tsx',
  'apps/web/src/test/series.test.tsx',
  'apps/worker/src/index.ts',
  'apps/worker/src/routes/agenda.ts',
  'apps/worker/src/routes/auth/me.ts',
  'apps/worker/src/routes/convocacoes.ts',
  'apps/worker/src/routes/eventos.ts',
  'apps/worker/src/routes/importacao-agenda.ts',
  'apps/worker/src/routes/series-recorrencia.ts',
  'apps/worker/src/routes/vinculos_funcionais.ts',
  'apps/worker/src/security/permissoes.ts',
  'apps/worker/src/services/conflitos-agenda.ts',
  'apps/worker/src/services/importacao-agenda-catalogo.ts',
  'apps/worker/src/services/importacao-agenda-conflitos.ts',
  'apps/worker/src/services/importacao-agenda-elegibilidade.ts',
  'apps/worker/src/services/importacao-agenda-existentes.ts',
  'apps/worker/src/services/importacao-agenda-identidade.ts',
  'apps/worker/src/services/importacao-agenda-plano.ts',
  'apps/worker/src/services/importacao-agenda-previa.ts',
  'apps/worker/src/services/importacao-agenda-resolver.ts',
  'apps/worker/src/services/importacao-agenda-revalidacao.ts',
  'apps/worker/src/services/projecao-convocacao-pa.ts',
  'apps/worker/src/services/sincronizacao-gt.ts',
  'apps/worker/src/test/convocacoes.spec.ts',
  'apps/worker/src/test/eventos-pessoais-segregacao.spec.ts',
  'apps/worker/src/test/eventos.spec.ts',
  'apps/worker/src/test/importacao-agenda-autorizacao-lab.ts',
  'apps/worker/src/test/importacao-agenda-carga-lab.ts',
  'apps/worker/src/test/importacao-agenda-carga.spec.ts',
  'apps/worker/src/test/importacao-agenda-catalogo.spec.ts',
  'apps/worker/src/test/importacao-agenda-concorrencia.spec.ts',
  'apps/worker/src/test/importacao-agenda-conflitos.spec.ts',
  'apps/worker/src/test/importacao-agenda-elegibilidade.spec.ts',
  'apps/worker/src/test/importacao-agenda-executor-lab.ts',
  'apps/worker/src/test/importacao-agenda-executor.spec.ts',
  'apps/worker/src/test/importacao-agenda-exportador.spec.ts',
  'apps/worker/src/test/importacao-agenda-identidade.spec.ts',
  'apps/worker/src/test/importacao-agenda-paridade-lab.ts',
  'apps/worker/src/test/importacao-agenda-paridade.spec.ts',
  'apps/worker/src/test/importacao-agenda-plano.spec.ts',
  'apps/worker/src/test/importacao-agenda-previa.spec.ts',
  'apps/worker/src/test/importacao-agenda-resolver.spec.ts',
  'apps/worker/src/test/importacao-agenda-revalidacao.spec.ts',
  'apps/worker/src/test/importacao-agenda-versionamento-lab.ts',
  'apps/worker/src/test/importacao-agenda-versionamento.spec.ts',
  'apps/worker/src/test/series-recorrencia.spec.ts',
  'apps/worker/test-d1-importacao/exportar-schema-lab.ts',
  'apps/worker/test-d1-importacao/institucional.ts',
  'apps/worker/test-d1-importacao/worker.ts',
  'apps/worker/test-d1-importacao/wrangler.toml',
  'docs/importacao-agenda-2027-persistencia.md',
  'docs/inventario-codigos-telas.md',
  'packages/shared/src/index.ts',
  'packages/shared/src/schemas/importacao-agenda-2027.ts',
  'packages/shared/src/test/importacao-agenda-2027.spec.ts',
  'pnpm-lock.yaml',
  'scripts/preflight.mjs',
  'scripts/preflight.test.mjs',
]
function release501Event(overrides = {}) {
  return {
    number: 501,
    pull_request: {
      number: 501,
      base: { ref: 'main', repo: { full_name: release501Repo } },
      head: { ref: release501Head, sha, repo: { full_name: release501Repo } },
    },
    ...overrides,
  }
}
function release501Scenario(overrides = {}) {
  return scenario({
    base: 'main',
    head: release501Head,
    actualSha: 'c'.repeat(40),
    expectedSha: 'c'.repeat(40),
    changes: release501Paths,
    githubEvent: release501Event(),
    repository: release501Repo,
    statusTarget: 'apps/worker/src/routes/agenda.ts',
    ...overrides,
  })
}
test('release #501: somente evento legitimo e exatamente 74 caminhos, com impacto', () => {
  const r = release501Scenario({ output: true })
  assert.equal(r.status, 0, r.log)
  assert.match(r.outputs, /worker_changed=true/)
  assert.match(r.outputs, /web_changed=true/)
  assert.match(r.outputs, /migration_changed=false/)
  assert.deepEqual(r.diffRefs, [
    '--name-only origin/main...' + sha,
    '--name-status origin/main...' + sha,
  ])
})
test('release #501: migration presente em main e no head real não desaparece do escopo', () => {
  // Ambas as branches alteram a mesma migration. O merge-base real continua
  // homologado, mas o diff do merge sintético contra main omite a migration.
  const r = release501Scenario({
    changes: [...release501Paths, 'apps/worker/drizzle/0054.sql'],
    syntheticChanges: release501Paths,
    syntheticMergeBase: 'b'.repeat(40),
    output: true,
  })
  assert.equal(r.status, 1, r.log)
  assert.match(r.log, /Arquivos alterados: 75/)
  assert.match(r.log, /PR #501: escopo divergente/)
  assert.match(r.outputs, /migration_changed=true/)
  assert.deepEqual(r.diffRefs, [
    '--name-only origin/main...' + sha,
    '--name-status origin/main...' + sha,
  ])
})
test('release #501: diffs fora do conjunto, ausentes, duplicados e nomes espacados falham', () => {
  const substitutions = [
    [...release501Paths, 'apps/worker/src/routes/novidade.ts'],
    release501Paths.slice(1),
    [...release501Paths.slice(1), 'apps/web/src/App.tsx'],
    [...release501Paths, release501Paths[0]],
    release501Paths.map(p => p === 'scripts/preflight.test.mjs' ? 'scripts/preflight.test.mjs ' : p),
    release501Paths.map(p => p === 'scripts/preflight.test.mjs' ? ' scripts/preflight.test.mjs' : p),
  ]
  for (const changes of substitutions) {
    const r = release501Scenario({ changes })
    assert.equal(r.status, 1, r.log)
    assert.match(r.log, /PR #501: escopo divergente/)
  }
})
test('release #501: caminhos LGPD, migration, SRE e workflows de laboratorio bloqueados', () => {
  const bad = [
    'apps/worker/src/routes/lgpd.ts',
    'apps/worker/src/security/lgpd-termos.ts',
    'apps/web/src/components/lgpd/ConfirmarCiencia.tsx',
    'apps/worker/drizzle/0053_ciencias_privacidade.sql',
    'apps/worker/src/db/ciencias_privacidade.ts',
    'apps/worker/migrations/0054.sql',
    'apps/web/src/services/release-integrity.mjs',
    'scripts/release-integrity.mjs',
    '.github/workflows/deploy-pages-beta.yml',
    '.github/workflows/lab-importacao-492.yml',
    '.github/workflows/lab-d1-importacao-493.yml',
  ]
  for (const path of bad) {
    const r = release501Scenario({ changes: [...release501Paths.slice(1), path] })
    assert.equal(r.status, 1, path + '\n' + r.log)
    assert.match(r.log, /PR #501: escopo divergente/)
  }
})
test('release #501: origem de rename e copy de migration/LGPD ou fora da lista falha', () => {
  const cases = [
    { renameSource: 'apps/worker/drizzle/0053_ciencias_privacidade.sql' },
    { renameSource: 'apps/worker/src/routes/lgpd.ts' },
    { copySource: 'apps/web/src/components/lgpd/Gate.tsx' },
    { copySource: '.github/workflows/lab-importacao-492.yml' },
    { copySource: 'apps/worker/src/routes/extra.ts' },
    { renameSource: 'apps/worker/src/routes/extra.ts' },
  ]
  for (const changes of cases) {
    const r = release501Scenario(changes)
    assert.equal(r.status, 1, JSON.stringify(changes) + '\n' + r.log)
    assert.match(r.log, /PR #501: escopo divergente/)
  }
})
test('release #501: outras PRs, repo, head, base ou evento rejeitados', () => {
  const pr = release501Event().pull_request
  for (const options of [
    { repository: 'outro/repo' },
    { githubEvent: release501Event({ number: 499 }) },
    { githubEvent: release501Event({ pull_request: { ...pr, number: 500 } }) },
    { githubEvent: release501Event({ pull_request: { ...pr, head: { ref: 'release/qualquer', repo: { full_name: release501Repo } } } }) },
    { githubEvent: release501Event({ pull_request: { ...pr, base: { ref: 'develop', repo: { full_name: release501Repo } } } }) },
    { githubEvent: release501Event({ pull_request: { ...pr, head: { ref: release501Head, repo: { full_name: 'outro/repo' } } } }) },
    { head: 'release/outra-branch' },
    { eventName: 'workflow_dispatch' },
    { rawEvent: '{broken' },
    { githubEvent: null },
  ]) {
    const r = release501Scenario(options)
    assert.equal(r.status, 1, JSON.stringify(options) + '\n' + r.log)
    assert.match(r.log, /PR para main deve partir de develop/)
  }
})
test('release #501: merge sintético de main avançada não altera base real da release', () => {
  const r = release501Scenario({
    mergeBase: '3f09717f7ff9e2ed93fd86b5d27280d488e13537',
    syntheticMergeBase: 'b'.repeat(40),
  })
  assert.equal(r.status, 0, r.log)
})
test('release #501: head real rebaseado em main posterior é rejeitado, mesmo com merge sintético', () => {
  const r = release501Scenario({
    mergeBase: 'b'.repeat(40),
    syntheticMergeBase: '3f09717f7ff9e2ed93fd86b5d27280d488e13537',
  })
  assert.equal(r.status, 1, r.log)
  assert.match(r.log, /PR #501: escopo divergente/)
})
test('release #501: SHA ausente ou divergente no evento falha fechado', () => {
  const pr = release501Event().pull_request
  for (const headSha of [undefined, 'b'.repeat(40), 'invalido']) {
    const r = release501Scenario({ githubEvent: release501Event({
      pull_request: { ...pr, head: { ...pr.head, sha: headSha } },
    }) })
    assert.equal(r.status, 1, r.log)
  }
})

test('release #501: merge-base diferente de 3f09717 falha mesmo com os 74 caminhos iguais', () => {
  const r = release501Scenario({ mergeBase: 'b'.repeat(40) })
  assert.equal(r.status, 1, r.log)
  assert.match(r.log, /PR #501: escopo divergente/)
})
test('release #501: SHA, diff, NUL e declaracoes de producao continuam bloqueantes', () => {
  for (const changes of [
    { expectedSha: 'b'.repeat(40) },
    { fetchFails: true },
    { diffFails: true },
    { statusFails: true },
    { malformedStatus: true },
    { malformedNames: true },
    { omitDeclaration: 'PIN_PEPPER' },
    { omitDeclaration: 'PROD_API_URL' },
  ]) {
    const r = release501Scenario(changes)
    assert.equal(r.status, 1, JSON.stringify(changes) + '\n' + r.log)
  }
})
