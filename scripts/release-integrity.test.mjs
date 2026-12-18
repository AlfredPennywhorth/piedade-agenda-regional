import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stamp, verifyLocal, verifyRemote, preparePagesBeta, MANIFEST } from './release-integrity.mjs'

const sha = 'a'.repeat(40)
async function fixture(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'sre-01-'))
  try {
    await mkdir(join(dir, 'assets'))
    await writeFile(join(dir, 'index.html'), '<html>ok</html>')
    await writeFile(join(dir, 'assets', 'app.js'), 'console.log("ok")')
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
function fakeFetcher(files) {
  return async url => {
    const u = new URL(url)
    const path = u.pathname === '/' ? 'index.html' : u.pathname.slice(1)
    const value = files.get(path)
    return value === undefined ? new Response('not found', { status: 404 }) : new Response(value)
  }
}
test('stamp deterministic, verify same SHA and environment', () => fixture(async dir => {
  const first = await stamp(dir, sha, 'beta')
  const snapshot = await readFile(join(dir, MANIFEST), 'utf8')
  const second = await stamp(dir, sha, 'beta')
  assert.deepEqual(first, second)
  assert.equal(await readFile(join(dir, MANIFEST), 'utf8'), snapshot)
  assert.equal((await verifyLocal(dir, sha, 'beta')).files.length, 2)
  await assert.rejects(verifyLocal(dir, 'b'.repeat(40), 'beta'), /divergente/)
  await assert.rejects(verifyLocal(dir, sha, 'production'), /divergente/)
}))
test('modified or missing asset fails closed', () => fixture(async dir => {
  await stamp(dir, sha, 'beta')
  await writeFile(join(dir, 'assets', 'app.js'), 'tampered')
  await assert.rejects(verifyLocal(dir, sha, 'beta'), /divergente/)
}))
test('malformed SHA, environment, missing index and symlink fail', () => fixture(async dir => {
  await assert.rejects(stamp(dir, 'a'.repeat(39), 'beta'), /SHA/)
  await assert.rejects(stamp(dir, sha, 'staging'), /Ambiente/)
  await symlink(join(dir, 'index.html'), join(dir, 'assets', 'linked.html'))
  await assert.rejects(stamp(dir, sha, 'beta'), /Symlink/)
}))
test('remote verification validates manifest and every published file', () => fixture(async dir => {
  const manifest = await stamp(dir, sha, 'beta')
  const files = new Map()
  files.set(MANIFEST, JSON.stringify(manifest))
  for (const entry of manifest.files) files.set(entry.path, await readFile(join(dir, entry.path)))
  const fetcher = fakeFetcher(files)
  assert.deepEqual(await verifyRemote('https://beta.example.org', manifest, fetcher), {
    sha, environment: 'beta', checkedFiles: 2,
  })
  files.set('assets/app.js', 'altered')
  await assert.rejects(verifyRemote('https://beta.example.org', manifest, fetcher), /divergente/)
  files.set('assets/app.js', await readFile(join(dir, 'assets', 'app.js')))
  files.set(MANIFEST, JSON.stringify({ ...manifest, sha: 'b'.repeat(40) }))
  await assert.rejects(verifyRemote('https://beta.example.org', manifest, fetcher), /Manifesto remoto/)
}))
test('remote network failure, missing file and unsafe origin fail closed', () => fixture(async dir => {
  const manifest = await stamp(dir, sha, 'beta')
  await assert.rejects(verifyRemote('http://localhost:8787', manifest, fakeFetcher(new Map())), /HTTPS/)
  await assert.rejects(verifyRemote('https://beta.example.org/path', manifest, fakeFetcher(new Map())), /HTTPS/)
  await assert.rejects(verifyRemote('https://beta.example.org', manifest, fakeFetcher(new Map())), /HTTP 404/)
  await assert.rejects(verifyRemote('https://beta.example.org', manifest, async () => { throw new Error('offline') }), /offline/)
}))

test('Cloudflare Pages control files are not mistaken for served assets', () => fixture(async dir => {
  await writeFile(join(dir, '_headers'), '/*\n  Cache-Control: no-store\n')
  await writeFile(join(dir, '_redirects'), '/foo /bar 301\n')
  const manifest = await stamp(dir, sha, 'beta')
  assert.deepEqual(manifest.files.map(f => f.path), ['assets/app.js', 'index.html'])
  await verifyLocal(dir, sha, 'beta')
}))

test('canonical Pages HTML paths are verified without following redirects', () => fixture(async dir => {
  await mkdir(join(dir, 'guide'))
  await writeFile(join(dir, 'contact.html'), '<html>contact</html>')
  await writeFile(join(dir, 'guide', 'index.html'), '<html>guide</html>')
  const manifest = await stamp(dir, sha, 'beta')
  const canonical = new Map([
    ['release-integrity.json', JSON.stringify(manifest)],
    ['/', await readFile(join(dir, 'index.html'))],
    ['contact', await readFile(join(dir, 'contact.html'))],
    ['guide/', await readFile(join(dir, 'guide', 'index.html'))],
    ['assets/app.js', await readFile(join(dir, 'assets', 'app.js'))],
  ])
  const paths = []
  const fetched = async (url, options) => {
    const u = new URL(url)
    const pathname = u.pathname.slice(1)
    paths.push(u.pathname)
    assert.equal(options.redirect, 'error')
    const value = canonical.get(pathname || '/')
    return value === undefined ? new Response('missing', { status: 404 }) : new Response(value)
  }
  assert.equal((await verifyRemote('https://beta.example.org', manifest, fetched)).checkedFiles, 4)
  assert.deepEqual(paths, ['/release-integrity.json', '/assets/app.js', '/contact', '/guide/', '/'])
  canonical.set('contact', '<html>wrong</html>')
  await assert.rejects(verifyRemote('https://beta.example.org', manifest, fetched), /divergente/)
}))

test('prepare Beta build removes only the known SPA catch-all before stamping', () => fixture(async dir => {
  await writeFile(join(dir, '_redirects'), '/* /index.html 200\n')
  const result = await preparePagesBeta(dir)
  assert.deepEqual(result, { spaFallback: 'cloudflare-pages-default', removedCatchAll: true })
  await assert.rejects(readFile(join(dir, '_redirects'), 'utf8'), /ENOENT/)
  await stamp(dir, sha, 'beta')
  await verifyLocal(dir, sha, 'beta')
}))
test('prepare Beta build fails closed for unknown rules and a root 404', () => fixture(async dir => {
  await writeFile(join(dir, '_redirects'), '/old /new 301\n')
  await assert.rejects(preparePagesBeta(dir), /inesperadas/)
  assert.equal(await readFile(join(dir, '_redirects'), 'utf8'), '/old /new 301\n')
  await writeFile(join(dir, '_redirects'), '/* /index.html 200\n')
  await writeFile(join(dir, '404.html'), '<html>custom not found</html>')
  await assert.rejects(preparePagesBeta(dir), /404.html raiz/)
  assert.equal(await readFile(join(dir, '_redirects'), 'utf8'), '/* /index.html 200\n')
}))
test('catch-all rewrite would prevent manifest retrieval; preparation restores direct assets', () => fixture(async dir => {
  await writeFile(join(dir, '_redirects'), '/* /index.html 200\n')
  const manifest = await stamp(dir, sha, 'beta')
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, 'error')
    const u = new URL(url)
    let bytes
    try {
      const rule = await readFile(join(dir, '_redirects'), 'utf8')
      if (rule.trim() === '/* /index.html 200') bytes = await readFile(join(dir, 'index.html'))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    if (!bytes) {
      const path = u.pathname === '/' ? 'index.html' : u.pathname.slice(1)
      bytes = await readFile(join(dir, path))
    }
    return new Response(bytes)
  }
  await assert.rejects(verifyRemote('https://beta.example.org', manifest, fetcher), /Unexpected token|not valid JSON|JSON/)
  await preparePagesBeta(dir)
  const result = await verifyRemote('https://beta.example.org', manifest, fetcher)
  assert.equal(result.checkedFiles, 2)
}))
