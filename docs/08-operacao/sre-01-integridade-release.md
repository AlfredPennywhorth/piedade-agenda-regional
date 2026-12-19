# SRE-01 — integridade de artefatos Pages Beta

Estado: PR #500 para develop, sem autorizacao de merge, deploy ou acesso a D1. Esta revisao incorpora os apontamentos da auditoria substituta somente leitura.

## Garantias implementadas

- O workflow Pages Beta exige expected_sha completo, confere a branch develop e o checkout e nao promove automaticamente.
- A geracao do manifesto (schema 2) inventaria o conteudo publicado em no maximo 2.000 caminhos, com SHA-256 e tamanho de cada arquivo.
- Os arquivos de controle _headers e _redirects integram o manifesto com hash e sinalizador control=true. Eles sao configuracoes consumidas pelo Cloudflare Pages, nao URLs publicas: sua integridade e validada no build e no manifesto, nao por GET direto. As regras de _headers sao adicionalmente verificadas pelo efeito HTTP observado em / (CSP exata e Cache-Control no-store) e /release-integrity.json (no-store e JSON).
- Em Beta, prepare-beta substitui exclusivamente a regra conhecida `/* /index.html 200` do artefato dist por um arquivo _redirects de comentario valido e adiciona regra de cache-control no-store para /. O arquivo fonte de redirects e os workflows de producao nao mudam. Desvios inesperados em _redirects, _headers e 404.html raiz bloqueiam o preparo.
- Symlinks em raiz, arquivos e subpastas de dist sao rejeitados. Limites de 2.000 arquivos e 30 MiB por arquivo sao aplicados durante a caminhada/leitura, nao somente apos leitura completa.
- Verificacao de recursos remotos por streams de tamanho limitado, com checagem adicional de Content-Length. Nenhum corpo de 30 MiB+ e carregado integralmente antes da decisao de limite.
- URLs de recursos sao formadas por segmentos codificados com encodeURIComponent, impedindo interpretacao acidental de #, ? e outros metacaracteres como fragmentos/queries.
- HTML usa URL canonica de Pages sem seguir redirecionamentos. O manifesto e index sao verificados primeiro com query anti-cache e novamente por suas URLs limpas para detectar contaminacao/staleness de cache.
- Se um arquivo ou cabecalho divergir, ou houver resposta HTTP/stream indevida, a verificacao falha. Testes isolados de regressao rodam no CI sem credenciais ou rede.
- O CI declara `permissions: contents: read` e `persist-credentials: false` no checkout. As actions antigas continuam sem pin por SHA nesta rodada.

## Compatibilidade com _headers do Stitch e formato HTTP

- O parser de `_headers` aceita atribuicoes `Header: valor` e diretivas de remocao `! Header` em blocos de caminho distintos. O bloco de `tools/homologacao-stitch/build.mjs` remove Content-Security-Policy apenas em `/homologacao-stitch/*` e permanece permitido. Diretivas malformadas bloqueiam o manifesto.
- Remocao de `Content-Security-Policy` na secao global `/*` e de `Cache-Control` ou `Content-Type` em `/` e `/release-integrity.json` e rejeitada. As validacoes obrigatorias da CSP, cache no-store e tipo JSON permanecem.
- O tipo de midia remoto do manifesto e comparado como token exato `application/json`, desconsiderando apenas parametros posteriores a `;`. `application/jsonp` e `application/json-invalid` sao rejeitados; `application/json; charset=utf-8` e aceito.
- Os testes de regressao usam a sequencia literal de cabeçalhos gerada pelo Stitch e exercitam `prepare-beta`, `stamp` e `verify-local`, alem de cobrirem as remocoes proibidas e as respostas HTTP com Content-Type enganoso.

## Limites importantes — NAO confundir com garantia

**Arquivo extra publicado:** a sondagem `evil.js` descrita na auditoria pode passar porque a verificacao HTTP por lista conhecida valida integridade dos arquivos esperados, mas nao consegue enumerar arquivos desconhecidos no projeto remoto. O hash local e a listagem de arquivos no dist impedem extras locais nao registrados, mas nao provam ausencia de extras na origem Pages. Isto exige consultar um inventario confiavel de arquivos do deployment da Cloudflare (com autenticacao apropriada) e comparar o conjunto publicado com o manifesto. Nao implementado nem declarado como aprovado; requer decisao de credenciais/escopo e confirmacao da capacidade do endpoint antes de integrar.

**Publicacao ja realizada:** a verificacao remota acontece depois de um deploy Beta autorizado separadamente. Falha posterior bloqueia a conclusao do workflow, mas nao reverte automaticamente a publicacao.

**Paridade Worker/Pages:** nao ha SHA verificavel do Worker em /health; SRE-01 nao fornece paridade com Worker/D1.

**Proveniencia:** os hashes provam igualdade de bytes do build com os recursos consultados, nao assinatura criptografica do operador nem integridade de todos os estados do CDN.

## Alternativas para resolver o inventario remoto (dependem de decisao)

1. Preferencial: token de auditoria **Cloudflare Pages Read** especifico para o projeto/conta, injetado apenas em passo de leitura explicitamente autorizado. Verificar previamente que a API de detalhes do deployment realmente expoe os caminhos de arquivos; listagem de deployments sem inventario nao prova ausencia de extras. Caso nao exponha, interromper e reavaliar.
2. Alternativa restrita: usar um inventario exportado de forma autenticada e assinada/atestada fora do workflow e compara-lo em laboratorio local, sem adicionar segredos ao CI. So valido se contiver todos os caminhos do deployment e estiver vinculado ao ID e SHA corretos.
3. Nao confundir a lista local dos uploads do Wrangler com inventario remoto: ela nao detecta arquivos acrescentados na origem apos a publicacao.

Nenhuma credencial foi ampliada, movida ou acessada nesta PR.

## Procedimento futuro

1. Obter autorizacao separada para qualquer merge em develop ou deploy Beta.
2. Conferir HEAD, CI, preflight, revisoes, permissao do operador e dependencias.
3. Em futura homologacao autorizada: confirmar SHA, ID do workflow, manifesto e cabecalhos, verificar URLs com/sem anti-cache e executar smoke Beta.
4. Em falha apos deploy, interromper promocoes, comparar estado publico, investigar, e planejar rollback manual autorizado. Nao repetir deploy automaticamente.
5. Mantem-se integralmente a protecao de main, workflows de producao, LGPD, regras de negocio e D1.

## Testes

`node --test scripts/release-integrity.test.mjs` — hash dos controles, adulteracao, cabecalhos HTTP, URLs canonicas/especiais, cache limpo vs anti-cache, streaming e Content-Length, limite local de tamanho/quantidade, symlinks, fallback SPA e falhas de rede. Tambem sob CI padrao.

Dependencias: Node 20 e bibliotecas nativas; nenhuma nova dependencia.
