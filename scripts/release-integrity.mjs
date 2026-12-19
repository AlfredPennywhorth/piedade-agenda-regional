#!/usr/bin/env node
// SRE-01: bounded build provenance; no D1, deployments or credentials.
import { createHash } from 'node:crypto'
import { lstat, readdir, open, writeFile } from 'node:fs/promises'
import { resolve, relative, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

export const MANIFEST = 'release-integrity.json'
export const MAX_FILES = 2000
export const MAX_FILE_BYTES = 30 * 1024 * 1024
const CHUNK = 64 * 1024
const SHA_RE = /^[0-9a-f]{40}$/
const CONTROL_FILES = new Set(['_headers', '_redirects'])

function requireIdentity(sha, environment) {
  if (!SHA_RE.test(sha || '')) throw new Error('SHA completo e minusculo de 40 caracteres obrigatorio')
  if (!['beta', 'production'].includes(environment)) throw new Error('Ambiente invalido')
}
function checkRoot(root) {
  return lstat(root).then(st => {
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Raiz dist deve ser diretorio real sem symlink')
  })
}
async function listFiles(root) {
  await checkRoot(root)
  const paths = []
  async function walk(folder) {
    const entries = await readdir(folder, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const absolute = join(folder, entry.name)
      const st = await lstat(absolute)
      if (st.isSymbolicLink()) throw new Error('Symlink nao permitido em dist: ' + entry.name)
      if (st.isDirectory()) await walk(absolute)
      else if (st.isFile()) {
        const pathname = relative(root, absolute).split(sep).join('/')
        if (pathname !== MANIFEST) {
          if (paths.length >= MAX_FILES) throw new Error('Quantidade de arquivos acima do limite')
          if (st.size > MAX_FILE_BYTES) throw new Error('Arquivo acima do limite: ' + pathname)
          paths.push(pathname)
        }
      } else throw new Error('Tipo de arquivo nao suportado: ' + entry.name)
    }
  }
  await walk(root)
  return paths.sort()
}
async function boundedFile(file, collect = false) {
  const st = await lstat(file)
  if (st.isSymbolicLink() || !st.isFile()) throw new Error('Arquivo irregular: ' + file)
  if (st.size > MAX_FILE_BYTES) throw new Error('Arquivo acima do limite: ' + file)
  const handle = await open(file, 'r')
  const hash = createHash('sha256')
  const blocks = []
  let size = 0
  try {
    const buffer = Buffer.alloc(CHUNK)
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      size += bytesRead
      if (size > MAX_FILE_BYTES) throw new Error('Arquivo acima do limite: ' + file)
      const bytes = buffer.subarray(0, bytesRead)
      hash.update(bytes)
      if (collect) blocks.push(Buffer.from(bytes))
    }
  } finally {
    await handle.close()
  }
  return { size, sha256: hash.digest('hex'), bytes: collect ? Buffer.concat(blocks) : undefined }
}
function expectedHeaderPolicy(contents) {
  const blocks = contents.split(/\r?\n/)
  let section = ''
  let csp = null
  let rootCache = null
  let manifestCache = null
  let manifestType = null
  for (const line of blocks) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    if (!/^\s/.test(line)) section = line.trim()
    else {
      const directive = line.trim()
      if (directive.startsWith('!')) {
        const removal = /^!\\s*([A-Za-z0-9-]+)$/.exec(directive)
        if (!removal) throw new Error('Diretiva de remocao malformada em _headers')
        const removed = removal[1].toLowerCase()
        const isProtected = (section === '/*' && removed === 'content-security-policy')
          || ((section === '/' || section === '/' + MANIFEST)
            && (removed === 'cache-control' || removed === 'content-type'))
        if (isProtected) throw new Error('Remocao de cabecalho protegido em _headers: ' + removed)
        continue
      }
      const ix = line.indexOf(':')
      if (ix < 0) throw new Error('Cabecalho malformado em _headers')
      const key = line.slice(0, ix).trim().toLowerCase()
      const val = line.slice(ix + 1).trim()
      if (section === '/*' && key === 'content-security-policy') csp = val
      if (section === '/' && key === 'cache-control') rootCache = val
      if (section === '/' + MANIFEST && key === 'cache-control') manifestCache = val
      if (section === '/' + MANIFEST && key === 'content-type') manifestType = val
    }
  }
  if (!csp || !csp.includes("default-src 'self'")) throw new Error('CSP ausente em _headers')
  if (!rootCache || !/\bno-store\b/i.test(rootCache)) throw new Error('Cache-Control no-store ausente em /')
  if (!manifestCache || !/\bno-store\b/i.test(manifestCache)) throw new Error('Cache-Control no-store ausente no manifesto')
  if (manifestType !== 'application/json') throw new Error('Content-Type de manifesto incorreto')
  return { csp, rootCache, manifestCache, manifestType }
}
export async function makeManifest(directory, sha, environment) {
  requireIdentity(sha, environment)
  const root = resolve(directory)
  const paths = await listFiles(root)
  if (!paths.includes('index.html')) throw new Error('Build sem index.html')
  if (!paths.includes('_headers') || !paths.includes('_redirects')) {
    throw new Error('Controles _headers e _redirects obrigatorios')
  }
  const files = []
  let policy
  for (const path of paths) {
    const result = await boundedFile(join(root, path), path === '_headers')
    files.push({ path, size: result.size, sha256: result.sha256, ...(CONTROL_FILES.has(path) ? { control: true } : {}) })
    if (path === '_headers') policy = expectedHeaderPolicy(result.bytes.toString('utf8'))
    if (path === '_redirects' && result.bytes !== undefined) throw new Error('Estado inesperado')
  }
  // Only the safe, public subset of the _headers policy is stored as expected effects.
  return { schema: 2, sha, environment, headerPolicy: policy, files }
}
export async function preparePagesBeta(directory) {
  const root = resolve(directory)
  await checkRoot(root)
  const redirects = join(root, '_redirects')
  const headerFile = join(root, '_headers')
  const rule = (await boundedFile(redirects, true)).bytes.toString('utf8')
  if (rule.trim() !== '/* /index.html 200') throw new Error('Regras Pages Beta inesperadas: revisao manual necessaria')
  try {
    await lstat(join(root, '404.html'))
    throw new Error('404.html raiz desabilita fallback SPA automatico Pages')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const idx = await lstat(join(root, 'index.html'))
  if (idx.isSymbolicLink() || !idx.isFile()) throw new Error('Build sem index.html regular')
  const h = (await boundedFile(headerFile, true)).bytes.toString('utf8')
  if (!h.includes('Content-Security-Policy:') || !h.includes('/release-integrity.json')) {
    throw new Error('Configuracao _headers nao reconhecida')
  }
  if (/^\/\r?$/m.test(h)) throw new Error('Regra raiz _headers preexistente exige revisao')
  // A comment-only _redirects is valid Pages syntax. Keeping it permits an
  // independently verifiable hash of the exact deployed control file.
  await writeFile(redirects, '# SPA fallback nativo Pages Beta; sem regras customizadas\n')
  await writeFile(headerFile, h.trimEnd() + '\n\n/\n  Cache-Control: no-store, max-age=0\n')
  return { spaFallback: 'cloudflare-pages-default', removedCatchAll: true }
}
export async function stamp(directory, sha, environment) {
  const manifest = await makeManifest(directory, sha, environment)
  await writeFile(join(resolve(directory), MANIFEST), JSON.stringify(manifest, null, 2) + '\n')
  return manifest
}
export async function verifyLocal(directory, sha, environment) {
  const expected = await makeManifest(directory, sha, environment)
  const raw = (await boundedFile(join(resolve(directory), MANIFEST), true)).bytes.toString('utf8')
  const published = JSON.parse(raw)
  if (JSON.stringify(expected) !== JSON.stringify(published)) {
    throw new Error('Manifesto divergente do build local, SHA ou ambiente')
  }
  return expected
}
function servedPath(path) {
  let result = path
  if (path === 'index.html') result = ''
  else if (path.endsWith('/index.html')) result = path.slice(0, -'index.html'.length)
  else if (path.endsWith('.html')) result = path.slice(0, -'.html'.length)
  return '/' + result.split('/').map(encodeURIComponent).join('/')
}
async function checkedResponse(response, path, expected, collect = false) {
  if (!response.ok) throw new Error('Resposta HTTP ' + response.status + ' em ' + path)
  const claimed = response.headers.get('content-length')
  if (claimed !== null && (!/^\d+$/.test(claimed) || Number(claimed) > MAX_FILE_BYTES)) {
    throw new Error('Content-Length invalido ou acima do limite em ' + path)
  }
  if (!response.body) throw new Error('Resposta sem stream em ' + path)
  const reader = response.body.getReader()
  const hash = createHash('sha256')
  const chunks = collect ? [] : null
  let size = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > MAX_FILE_BYTES) {
        await reader.cancel()
        throw new Error('Resposta acima do limite em ' + path)
      }
      hash.update(part.value)
      if (chunks) chunks.push(Buffer.from(part.value))
    }
  } finally {
    reader.releaseLock()
  }
  const computed = hash.digest('hex')
  if (expected && (size !== expected.size || computed !== expected.sha256)) {
    throw new Error('Artefato publicado divergente: ' + path)
  }
  return chunks ? Buffer.concat(chunks) : { size, sha256: computed }
}
function checkHeaders(response, policy, kind) {
  const got = response.headers
  if (kind === 'index') {
    if (got.get('content-security-policy') !== policy.csp) throw new Error('CSP publicado divergente')
    if (!/\bno-store\b/i.test(got.get('cache-control') || '')) throw new Error('index sem no-store')
  } else {
    if (!/\bno-store\b/i.test(got.get('cache-control') || '')) throw new Error('manifesto sem no-store')
    const mediaType = (got.get('content-type') || '').split(';', 1)[0].trim().toLowerCase()
    if (mediaType !== 'application/json') {
      throw new Error('Content-Type remoto do manifesto incorreto')
    }
  }
}
export async function verifyRemote(origin, localManifest, fetchFn = fetch) {
  const base = new URL(origin)
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('Origem HTTPS sem caminho, credenciais ou query obrigatoria')
  }
  const policy = localManifest.headerPolicy
  if (!policy || !Array.isArray(localManifest.files)) throw new Error('Manifesto sem politica validada')
  const request = async (path, useAntiCache, expect) => {
    const url = new URL(servedPath(path), base)
    if (useAntiCache) url.searchParams.set('integrity_sha', localManifest.sha)
    const response = await fetchFn(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000) })
    if (!response.ok) throw new Error('Resposta HTTP ' + response.status + ' em ' + path)
    if (path === MANIFEST) checkHeaders(response, policy, 'manifest')
    if (path === 'index.html') checkHeaders(response, policy, 'index')
    return checkedResponse(response, path, expect, path === MANIFEST && useAntiCache)
  }
  const manifestBytes = await request(MANIFEST, true, null)
  const remote = JSON.parse(manifestBytes.toString('utf8'))
  if (JSON.stringify(remote) !== JSON.stringify(localManifest)) {
    throw new Error('Manifesto remoto nao corresponde ao build aprovado')
  }
  for (const entry of localManifest.files) {
    if (entry.control) continue // _headers and _redirects are Pages configuration, not HTTP assets.
    const response = await request(entry.path, true, entry)
    if (!response) throw new Error('Resposta vazia')
  }
  // Clean URLs detect poisoned/stale cache that cache-busting queries can hide.
  await request(MANIFEST, false, { size: manifestBytes.length, sha256: createHash('sha256').update(manifestBytes).digest('hex') })
  const index = localManifest.files.find(f => f.path === 'index.html')
  await request('index.html', false, index)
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
