import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stamp, verifyLocal, verifyRemote, preparePagesBeta, MANIFEST, MAX_FILE_BYTES } from './release-integrity.mjs'

const sha = 'a'.repeat(40)
const baseHeaders = "/*\n  Content-Security-Policy: default-src 'self'\n\n/release-integrity.json\n  Cache-Control: no-store, max-age=0\n  Content-Type: application/json\n"
const preparedHeaders = baseHeaders + "\n/\n  Cache-Control: no-store, max-age=0\n"
async function fixture(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'sre-01-'))
  try {
    await mkdir(join(dir, 'assets'))
    await writeFile(join(dir, 'index.html'), '<html>ok</html>')
    await writeFile(join(dir, 'assets', 'app.js'), 'console.log("ok")')
    await writeFile(join(dir, '_headers'), preparedHeaders)
    await writeFile(join(dir, '_redirects'), '# SPA fallback nativo Pages Beta\n')
    return await fn(dir)
  } finally { await rm(dir, { recursive: true, force: true }) }
}
function fakeFetcher(files, customize = () => ({})) {
  return async (url, options) => {
    const u = new URL(url)
    const path = u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname.slice(1))
    const key = path === 'contact' ? 'contact.html' : path === 'guide/' ? 'guide/index.html' : path
    const val = files.get(key)
    const defaults = path === MANIFEST
      ? { 'content-type': 'application/json', 'cache-control': 'no-store, max-age=0' }
      : path === 'index.html'
        ? { 'content-security-policy': "default-src 'self'", 'cache-control': 'no-store, max-age=0' }
        : {}
    const cfg = customize(u, options, key)
    return val === undefined ? new Response('not found', { status: 404, headers: defaults }) : new Response(cfg.value ?? val, { headers: { ...defaults, ...(cfg.headers || {}) } })
  }
}
async function mapped(dir, manifest) {
  const files = new Map([[MANIFEST, JSON.stringify(manifest)]])
  for (const x of manifest.files.filter(f => !f.control)) files.set(x.path, await readFile(join(dir, x.path)))
  return files
}
test('manifest hashes controls and detects tampering, environment or SHA mismatch', () => fixture(async dir => {
  const m = await stamp(dir, sha, 'beta')
  assert.deepEqual(m.files.map(x => x.path), ['_headers', '_redirects', 'assets/app.js', 'index.html'])
  assert.equal(m.files.filter(x => x.control).length, 2)
  assert.deepEqual(await stamp(dir, sha, 'beta'), m)
  await verifyLocal(dir, sha, 'beta')
  await assert.rejects(verifyLocal(dir, 'b'.repeat(40), 'beta'), /divergente/)
  await assert.rejects(verifyLocal(dir, sha, 'production'), /divergente/)
  await writeFile(join(dir, '_redirects'), '# tampered\n')
  await assert.rejects(verifyLocal(dir, sha, 'beta'), /divergente/)
  await writeFile(join(dir, '_redirects'), '# SPA fallback nativo Pages Beta\n')
  await writeFile(join(dir, '_headers'), preparedHeaders + '# changed\n')
  await assert.rejects(verifyLocal(dir, sha, 'beta'), /divergente/)
}))
test('remote verifies assets, clean URLs, expected CSP and no-store', () => fixture(async dir => {
  const m = await stamp(dir, sha, 'beta')
  const files = await mapped(dir, m)
  assert.deepEqual(await verifyRemote('https://beta.example.org', m, fakeFetcher(files)), { sha, environment: 'beta', checkedFiles: 4 })
  files.set('assets/app.js', 'altered')
  await assert.rejects(verifyRemote('https://beta.example.org', m, fakeFetcher(files)), /divergente/)
  files.set('assets/app.js', await readFile(join(dir, 'assets', 'app.js')))
  await assert.rejects(verifyRemote('https://beta.example.org', m, fakeFetcher(files, u => u.pathname === '/' ? { headers: { 'content-security-policy': 'default-src *' } } : {})), /CSP/)
  await assert.rejects(verifyRemote('https://beta.example.org', m, fakeFetcher(files, u => u.pathname === '/' ? { headers: { 'cache-control': 'public' } } : {})), /no-store/)
  await assert.rejects(verifyRemote('https://beta.example.org', m, fakeFetcher(files, u => u.pathname.endsWith(MANIFEST) ? { headers: { 'content-type': 'text/html' } } : {})), /Content-Type/)
  await assert.rejects(verifyRemote('https://beta.example.org', m, fakeFetcher(files, u => !u.search ? { value: 'poisoned' } : {})), /divergente/)
  await assert.rejects(verifyRemote('https://beta.example.org', m, fakeFetcher(files, u => u.pathname.endsWith(MANIFEST) && !u.search ? { value: '{}' } : {})), /divergente/)
}))
test('canonical HTML and filename metacharacters are encoded and verified', () => fixture(async dir => {
  await mkdir(join(dir, 'guide'))
  await writeFile(join(dir, 'contact.html'), '<html>contact</html>')
  await writeFile(join(dir, 'guide', 'index.html'), '<html>guide</html>')
  await writeFile(join(dir, 'assets', 'a#b ?.js'), 'legitimate')
  const m = await stamp(dir, sha, 'beta')
  const files = await mapped(dir, m)
  const visited = []
  await verifyRemote('https://beta.example.org', m, async (url, options) => {
    visited.push(url.pathname)
    assert.equal(options.redirect, 'error')
    return fakeFetcher(files)(url, options)
  })
  assert.ok(visited.includes('/assets/a%23b%20%3F.js'))
  assert.ok(visited.includes('/contact'))
  assert.ok(visited.includes('/guide/'))
}))
test('stream read caps size with Content-Length and cumulative chunks', () => fixture(async dir => {
  const m = await stamp(dir, sha, 'beta')
  const files = await mapped(dir, m)
  await assert.rejects(verifyRemote('https://beta.example.org', m, fakeFetcher(files, u => u.pathname.endsWith(MANIFEST) ? { headers: { 'content-length': String(MAX_FILE_BYTES + 1) } } : {})), /Content-Length/)
  const stream = new ReadableStream({ start(c) {
    c.enqueue(new Uint8Array(15 * 1024 * 1024))
    c.enqueue(new Uint8Array(15 * 1024 * 1024))
    c.enqueue(new Uint8Array(1))
    c.close()
  } })
  await assert.rejects(verifyRemote('https://beta.example.org', m, fakeFetcher(files, u => u.pathname.includes('app.js') ? { value: stream } : {})), /acima do limite/)
}))
test('local file size, 2000-file cap, root symlinks and nested symlinks', () => fixture(async dir => {
  const p = join(dir, 'assets', 'big.bin')
  await writeFile(p, '')
  await truncate(p, MAX_FILE_BYTES + 1)
  await assert.rejects(stamp(dir, sha, 'beta'), /acima do limite/)
  await rm(p)
  for (let i = 0; i < 2000; i++) await writeFile(join(dir, 'assets', 'f' + i + '.txt'), '')
  await assert.rejects(stamp(dir, sha, 'beta'), /Quantidade de arquivos/)
  for (let i = 0; i < 2000; i++) await rm(join(dir, 'assets', 'f' + i + '.txt'))
  const alias = dir + '-link'
  await symlink(dir, alias, 'dir')
  try { await assert.rejects(stamp(alias, sha, 'beta'), /Raiz dist/) }
  finally { await rm(alias) }
  await symlink(join(dir, 'index.html'), join(dir, 'assets', 'linked.html'))
  await assert.rejects(stamp(dir, sha, 'beta'), /Symlink/)
}))
test('Beta prepare preserves control files as hashed assets and fails on unknown config', () => fixture(async dir => {
  await writeFile(join(dir, '_redirects'), '/* /index.html 200\n')
  await writeFile(join(dir, '_headers'), baseHeaders)
  assert.deepEqual(await preparePagesBeta(dir), { spaFallback: 'cloudflare-pages-default', removedCatchAll: true })
  assert.match(await readFile(join(dir, '_redirects'), 'utf8'), /^# SPA fallback/)
  assert.match(await readFile(join(dir, '_headers'), 'utf8'), /\/\n {2}Cache-Control: no-store/)
  const m = await stamp(dir, sha, 'beta')
  assert.equal(m.files.filter(x => x.control).length, 2)
  await verifyLocal(dir, sha, 'beta')
  await writeFile(join(dir, '_redirects'), '/old /new 301\n')
  await assert.rejects(preparePagesBeta(dir), /inesperadas/)
  await writeFile(join(dir, '_redirects'), '/* /index.html 200\n')
  await writeFile(join(dir, '_headers'), baseHeaders)
  await writeFile(join(dir, '404.html'), 'custom')
  await assert.rejects(preparePagesBeta(dir), /404.html raiz/)
}))
test('invalid identity, unsafe URL, missing asset and offline all fail', () => fixture(async dir => {
  await assert.rejects(stamp(dir, 'b'.repeat(39), 'beta'), /SHA/)
  await assert.rejects(stamp(dir, sha, 'staging'), /Ambiente/)
  const m = await stamp(dir, sha, 'beta')
  await assert.rejects(verifyRemote('http://localhost:8787', m, fakeFetcher(new Map())), /HTTPS/)
  await assert.rejects(verifyRemote('https://beta.example.org/path', m, fakeFetcher(new Map())), /HTTPS/)
  await assert.rejects(verifyRemote('https://beta.example.org', m, fakeFetcher(new Map())), /HTTP 404/)
  await assert.rejects(verifyRemote('https://beta.example.org', m, async () => { throw new Error('offline') }), /offline/)
}))


test('exact Stitch header block is accepted after prepare-beta and stamp', () => fixture(async dir => {
  await writeFile(join(dir, '_redirects'), '/* /index.html 200\n')
  await writeFile(join(dir, '_headers'), preparedHeaders.replace(/\n\/\n {2}Cache-Control: no-store, max-age=0\n$/, '') + '\n/homologacao-stitch/*\n  ! Content-Security-Policy\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Robots-Tag: noindex, nofollow\n/homologacao-stitch/referencias/*\n  Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups\n')
  await preparePagesBeta(dir)
  const manifest = await stamp(dir, sha, 'beta')
  assert.equal(manifest.files.some(f => f.path === '_headers' && f.control), true)
  await verifyLocal(dir, sha, 'beta')
}))
test('protected removal directives are blocked while Stitch-only removal remains allowed', () => fixture(async dir => {
  const good = preparedHeaders + '\n/homologacao-stitch/*\n  ! Content-Security-Policy\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Robots-Tag: noindex, nofollow\n/homologacao-stitch/referencias/*\n  Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups\n'
  await writeFile(join(dir, '_headers'), good)
  await stamp(dir, sha, 'beta')
  for (const [section, header] of [
    ['/*', 'Content-Security-Policy'],
    ['/', 'Cache-Control'],
    ['/', 'Content-Type'],
    ['/' + MANIFEST, 'Cache-Control'],
    ['/' + MANIFEST, 'Content-Type'],
  ]) {
    const bad = section === '/*'
      ? '/*\n  ! ' + header + '\n' + good
      : good + '\n' + section + '\n  ! ' + header + '\n'
    await writeFile(join(dir, '_headers'), bad)
    await assert.rejects(stamp(dir, sha, 'beta'), /Remocao de cabecalho protegido/)
  }
  await writeFile(join(dir, '_headers'), good)
  await stamp(dir, sha, 'beta')
}))
test('manifest Content-Type requires exact media type with optional parameters', () => fixture(async dir => {
  const manifest = await stamp(dir, sha, 'beta')
  const files = await mapped(dir, manifest)
  for (const badType of ['application/jsonp', 'application/json-invalid', 'text/html']) {
    await assert.rejects(
      verifyRemote('https://beta.example.org', manifest, fakeFetcher(files, u =>
        u.pathname.endsWith(MANIFEST) ? { headers: { 'content-type': badType } } : {})),
      /Content-Type remoto/,
    )
  }
  await verifyRemote('https://beta.example.org', manifest, fakeFetcher(files, u =>
    u.pathname.endsWith(MANIFEST) ? { headers: { 'content-type': 'application/json; charset=utf-8' } } : {}))
}))
