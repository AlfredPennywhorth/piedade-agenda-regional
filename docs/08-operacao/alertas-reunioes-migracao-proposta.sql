-- Minuta para revisão; fora do diretório de migrations automáticas.
-- Identificadores de entidades são snapshots opacos, sem chaves de push.
-- Não criar dependências que impeçam exclusões já permitidas pelo sistema.
CREATE TABLE alertas_reuniao_entregas (
  id TEXT PRIMARY KEY NOT NULL,
  evento_id TEXT NOT NULL,
  convocacao_id TEXT NOT NULL,
  membro_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('PUBLICACAO','LEMBRETE_24H','LEMBRETE_2H')),
  revisao TEXT NOT NULL,
  vencimento_em TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'PENDENTE' CHECK (estado IN ('PENDENTE','PROCESSANDO','ACEITO','FALHA','INCERTO','CANCELADO')),
  tentativas INTEGER NOT NULL DEFAULT 0 CHECK (tentativas >= 0),
  proxima_tentativa_em TEXT NOT NULL,
  lease_token TEXT,
  lease_ate TEXT,
  erro_categoria TEXT,
  aceito_em TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((tipo = 'PUBLICACAO' AND revisao = 'publicacao') OR (tipo <> 'PUBLICACAO' AND revisao <> 'publicacao')),
  CHECK ((estado = 'PROCESSANDO' AND lease_token IS NOT NULL AND lease_ate IS NOT NULL) OR (estado <> 'PROCESSANDO' AND lease_token IS NULL AND lease_ate IS NULL)),
  UNIQUE(evento_id,membro_id,subscription_id,tipo,revisao)
);
CREATE INDEX idx_alertas_reuniao_pendentes ON alertas_reuniao_entregas(estado,proxima_tentativa_em,id);
CREATE INDEX idx_alertas_reuniao_lease ON alertas_reuniao_entregas(estado,lease_ate);
CREATE INDEX idx_alertas_reuniao_evento ON alertas_reuniao_entregas(evento_id,estado);
