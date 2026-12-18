# SRE-01 — integridade de artefatos Pages Beta

Estado: proposta em PR para develop. Nenhum merge, deploy ou consulta D1 autorizado por este documento.

## Escopo e limites

- O workflow Pages Beta exige o SHA completo aprovado de develop, valida a branch e o commit do checkout.
- O build (incluindo os artefatos adicionais de homologação Stitch) é inventariado com SHA-256 por arquivo no manifesto publico /release-integrity.json.
- A checagem local falha se algum arquivo, ambiente ou SHA divergir.
- Apos um deploy Beta autorizado separadamente, o workflow compara o manifesto e o conteudo de cada arquivo servido pela URL Beta. Resposta ausente, divergente ou HTTP nao bem-sucedida causa falha do job, mas nao reverte um deploy ja realizado. A verificacao admite ate cinco tentativas com intervalos de cinco segundos para propagacao; divergencia persistente bloqueia o job.
- O arquivo JSON expoe apenas SHA de commit, ambiente, caminhos publicos de build, tamanhos e hashes; nunca segredos ou dados de usuarios.
- Arquivos de controle _headers e _redirects sao consumidos pelo Cloudflare Pages e nao sao expostos como ativos HTTP; por isso nao integram a lista de hashes de arquivos servidos.
- Em Beta, antes de gerar o manifesto, o build remove apenas a regra conhecida `/* /index.html 200` do arquivo `_redirects` gerado. O Pages nativo ja serve o root `index.html` em rotas SPA desconhecidas quando nao ha `404.html` na raiz. O script rejeita regras inesperadas ou 404.html raiz, evitando alteracao silenciosa do roteamento. Arquivo fonte `apps/web/public/_redirects` e workflows de producao permanecem inalterados.
- Testes simulam a reescrita anterior que devolve HTML no lugar do JSON do manifesto, validam a ausencia da regra no artefato Beta e cobrem o fallback sem acesso remoto.
- Arquivos HTML sao conferidos pelas URLs canonicas de Pages (index.html em /; caminhos /nome.html em /nome; subdiretorios /nome/index.html em /nome/), mantendo redirects bloqueados para impedir desvio de origem.
- O manifesto contem informacoes de proveniencia, mas NAO e atestado criptografico assinado. Os hashes verificam igualdade de bytes, nao identidade do operador.
- O SHA do Worker nao esta incluido: o endpoint /health atual nao expoe SHA de build. A paridade Worker/Pages/D1 e um gate futuro, que depende de identidade verificavel do Worker sem dados sensiveis. Nao afirmar paridade completa a partir da verificacao Pages.
- Nenhum workflow de producao, API, LGPD, regra de negocio, D1, merge ou deploy esta alterado nesta PR.

## Operacao futura (somente apos aprovacao separada)

1. Antes de publicar, registrar o SHA aprovado em develop.
2. No workflow Deploy Pages — Beta, selecionar develop e preencher expected_sha com os 40 caracteres.
3. Conferir CI/preflight/revisoes e autorizacao Beta antes de executar qualquer deploy.
4. O workflow falha fechado se github.sha, checkout e expected_sha nao coincidirem.
5. Depois do deploy, verificar o resultado do passo "Verificar artefatos efetivamente servidos por Pages Beta".
6. Guardar SHA, URL do run, horario e status em evidencia sem dados pessoais.
7. Em caso de falha pos-deploy, suspender novas promocoes, conferir cache/publicacao e diagnosticar. Nao tratar a falha como rollback automatico.

## Testes e reversao

Testes isolados via node --test scripts/release-integrity.test.mjs: determinismo, mudanca de SHA/ambiente, arquivo adulterado, entrada invalida, symlink, remoto adulterado/indisponivel e origem HTTPS obrigatoria. Nao exigem rede ou credenciais.

Rollback do recurso: PR especifica revertendo os arquivos de instrumentacao e o passo de CI/Pages Beta; manter a rastreabilidade do SHA e uma nova homologacao. Reverter o script NAO reverte deploy publicado ou D1.

## Restricoes de seguranca

O comando verify-remote deve receber exclusivamente origem HTTPS aprovada. Nao executar com URLs arbitrarias, endpoints autenticados ou servidores internos. Nao registrar corpo das respostas. Os bytes sao usados somente para comparacao SHA-256. Nao converter o manifesto em endpoint de diagnostico de banco.

## Dependencias

Node.js 20 (ja existente), modulo crypto e fs nativos; nenhuma dependencia externa ou servico pago.
