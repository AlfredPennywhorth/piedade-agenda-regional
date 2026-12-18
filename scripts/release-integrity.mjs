#!/usr/bin/env node
// SRE-01: public build provenance. No credentials, D1 access, or deployment.
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import { resolve, relative, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

export const MANIFEST = 'release-integrity.json'
const SHA_RE = /^[0-9a-f]{40}$/
const MAX_FILES = 2000
const MAX_FILE_BYTES = 30 * 1024 * 1024

function requireIdentity(sha, environment) {
  if (!SHA_RE.test(sha || '')) throw new Error('SHA completo e minusculo de 40 caracteres obrigatorio')
  if (!['beta', 'production'].includes(environment)) throw new Error('Ambiente invalido')
}
function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}
async function listFiles(root, folder = root) {
  const entries = await readdir(folder, { withFileTypes: true })
  const result = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    const absolute = join(folder, entry.name)
    const status = await lstat(absolute)
    if (status.isSymbolicLink()) throw new Error('Symlink nao permitido em dist: ' + entry.name)
    if (status.isDirectory()) result.push(...await listFiles(root, absolute))
    else if (status.isFile()) {
      const pathname = relative(root, absolute).split(sep).join('/')
      // Cloudflare Pages consumes these control files; they are not public HTTP assets.
      if (![MANIFEST, '_headers', '_redirects'].includes(pathname)) result.push(pathname)
    } else throw new Error('Tipo de arquivo nao suportado: ' + entry.name)
  }
  return result
}
export async function makeManifest(directory, sha, environment) {
  requireIdentity(sha, environment)
  const root = resolve(directory)
  const paths = (await listFiles(root)).sort()
  if (!paths.includes('index.html')) throw new Error('Build sem index.html')
  if (paths.length > MAX_FILES) throw new Error('Quantidade de arquivos acima do limite')
  const files = []
  for (const path of paths) {
    const bytes = await readFile(join(root, path))
    if (bytes.length > MAX_FILE_BYTES) throw new Error('Arquivo acima do limite: ' + path)
    files.push({ path, size: bytes.length, sha256: digest(bytes) })
  }
  return { schema: 1, sha, environment, files }
}
// Cloudflare Pages applies _redirects before static asset delivery, including
// release-integrity.json. The existing catch-all rewrite would turn JSON into HTML.
// Prepare only the Beta dist folder; do not modify source or production workflows.
export async function preparePagesBeta(directory) {
  const root = resolve(directory)
  const redirects = join(root, '_redirects')
  const rule = await readFile(redirects, 'utf8')
  if (rule.trim() !== '/* /index.html 200') {
    throw new Error('Regras Pages Beta inesperadas: revisao manual necessaria')
  }
  try {
    await lstat(join(root, '404.html'))
    throw new Error('404.html raiz desabilita fallback SPA automatico Pages')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const index = await lstat(join(root, 'index.html'))
  if (!index.isFile()) throw new Error('Build sem index.html regular')
  await rm(redirects)
  return { spaFallback: 'cloudflare-pages-default', removedCatchAll: true }
}

export async function stamp(directory, sha, environment) {
  const manifest = await makeManifest(directory, sha, environment)
  await writeFile(join(resolve(directory), MANIFEST), JSON.stringify(manifest, null, 2) + '\n', { flag: 'w' })
  return manifest
}
export async function verifyLocal(directory, sha, environment) {
  const expected = await makeManifest(directory, sha, environment)
  const published = JSON.parse(await readFile(join(resolve(directory), MANIFEST), 'utf8'))
  if (JSON.stringify(expected) !== JSON.stringify(published)) {
    throw new Error('Manifesto divergente do build local, SHA ou ambiente')
  }
  return expected
}
export async function verifyRemote(origin, localManifest, fetchFn = fetch) {
  const base = new URL(origin)
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('Origem HTTPS sem caminho, credenciais ou query obrigatoria')
  }
  const request = async path => {
    // Cloudflare Pages serves HTML through canonical URLs, without a redirect.
    // Keep redirects disabled so requests cannot escape the approved origin.
    let servedPath = path
    if (path === 'index.html') servedPath = ''
    else if (path.endsWith('/index.html')) servedPath = path.slice(0, -'index.html'.length)
    else if (path.endsWith('.html')) servedPath = path.slice(0, -'.html'.length)
    const url = new URL('/' + servedPath, base)
    url.searchParams.set('integrity_sha', localManifest.sha)
    const response = await fetchFn(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000) })
    if (!response.ok) throw new Error('Resposta HTTP ' + response.status + ' em ' + path)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > MAX_FILE_BYTES) throw new Error('Resposta acima do limite: ' + path)
    return bytes
  }
  const manifestBytes = await request(MANIFEST)
  const remote = JSON.parse(manifestBytes.toString('utf8'))
  if (JSON.stringify(remote) !== JSON.stringify(localManifest)) {
    throw new Error('Manifesto remoto nao corresponde ao build aprovado')
  }
  for (const entry of localManifest.files) {
    const bytes = await request(entry.path)
    if (bytes.length !== entry.size || digest(bytes) !== entry.sha256) {
      throw new Error('Artefato publicado divergente: ' + entry.path)
    }
  }
  return { sha: localManifest.sha, environment: localManifest.environment, checkedFiles: localManifest.files.length }
}
async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'prepare-beta' && args.length === 1) {
    const result = await preparePagesBeta(args[0])
    console.log('Pages Beta preparado: ' + result.spaFallback)
  } else if (command === 'stamp' && args.length === 3) {
    const result = await stamp(...args)
    console.log('Manifesto criado: ' + result.sha + ' (' + result.files.length + ' arquivos)')
  } else if (command === 'verify-local' && args.length === 3) {
    const result = await verifyLocal(...args)
    console.log('Build local verificado: ' + result.sha)
  } else if (command === 'verify-remote' && args.length === 4) {
    const [origin, directory, sha, environment] = args
    const local = await verifyLocal(directory, sha, environment)
    const result = await verifyRemote(origin, local)
    console.log('Pages verificado: ' + result.sha + ' (' + result.checkedFiles + ' arquivos)')
  } else throw new Error('Uso: prepare-beta <dist> ou stamp|verify-local <dist> <sha> <beta|production> ou verify-remote <https-origin> <dist> <sha> <ambiente>')
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error('SRE-01 bloqueou: ' + error.message); process.exitCode = 1 })
}
