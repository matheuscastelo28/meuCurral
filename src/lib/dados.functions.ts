/**
 * Server functions que executam as consultas no PostgreSQL.
 *
 * Nada é configurado à mão: quando a variável DATABASE_URL existe, a primeira
 * chamada já cria todas as tabelas/colunas (ver src/lib/pg.server.ts). Sem
 * DATABASE_URL, as chamadas retornam erro — não há mais fallback local.
 */
import { createServerFn } from "@tanstack/react-start";
import type { Sql } from "./pg.server";
import type { TransactionSql } from "postgres";
import { planoDaFazenda, planoMinimoDo, planoTemRecurso, type RecursoId } from "./planos";
import { PRODUTOS_LEITE, rotuloProduto } from "./produtos-leite";
import { especieDoAnimal } from "./especies";

const DERIVADOS_VALIDOS = new Set<string>(
  PRODUTOS_LEITE.filter((p) => p.valor !== "leite").map((p) => p.valor),
);

// ---------------------------------------------------------------------------
// Tipos trocados com o navegador
// ---------------------------------------------------------------------------

export interface FiltroRemoto {
  coluna: string;
  operador: "eq" | "neq" | "gte" | "lte" | "in" | "notIn";
  valor: unknown;
}

export interface PedidoConsulta {
  token: string | null;
  tabela: string;
  modo: "select" | "insert" | "update" | "delete";
  colunas?: string;
  filtros?: FiltroRemoto[];
  ordenacao?: { coluna: string; asc: boolean } | null;
  limite?: number | null;
  valores?: Record<string, unknown> | Record<string, unknown>[] | null;
  apenasContagem?: boolean;
  umUnico?: "single" | "maybe" | null;
}

export interface RespostaRemota {
  data: any;
  error: { message: string } | null;
  count: number;
}

// O driver do Postgres devolve colunas date/timestamp como objetos `Date`.
// O app inteiro trabalha com strings ISO, então normalizamos aqui antes de
// responder ao navegador.
function normalizarLinha(linha: unknown): unknown {
  if (linha === null || typeof linha !== "object") return linha;
  const normalizada: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(linha as Record<string, unknown>)) {
    normalizada[chave] = valor instanceof Date ? valor.toISOString() : valor;
  }
  return normalizada;
}

function normalizarLinhas(linhas: unknown[]): unknown[] {
  return linhas.map(normalizarLinha);
}

/**
 * Normaliza um brinco pra comparação: "2", "02" e "002" contam como o mesmo
 * brinco. Só mexe em brincos puramente numéricos — um brinco com letra
 * (ex: "A007") é comparado do jeito que foi digitado, sem tirar zeros.
 */
function normalizarBrinco(valor: string): string {
  const v = valor.trim();
  if (/^\d+$/.test(v)) {
    const semZeros = v.replace(/^0+/, "");
    return semZeros === "" ? "0" : semZeros;
  }
  return v;
}

/**
 * Confere se algum brinco em `entrada` já está em uso por outro animal da
 * mesma fazenda (brincos "equivalentes" por normalizarBrinco contam como
 * duplicados), tanto contra o que já existe no banco quanto entre si, caso
 * `entrada` traga mais de um animal de uma vez. `idExcluido` evita que uma
 * edição acuse o próprio animal de duplicidade.
 */
const STATUS_DE_SAIDA = ["vendido", "morto"];

/**
 * Lançamento que nasceu de uma venda (leite, derivado, animal, lote) não se
 * edita nem se apaga solto — a venda ficaria sem o dinheiro. Só pelo estorno.
 */
async function lancamentoDeVenda(sql: Sql, onde: unknown): Promise<string | null> {
  const ligados: { n: number }[] = await sql`
    select count(*)::int as n from vendas
    where financeiro_id in (select id from financeiro_lancamentos where ${onde as never})`;
  return (ligados[0]?.n ?? 0) > 0
    ? 'Esse lançamento veio de uma venda. Para desfazer, use "Estornar venda".'
    : null;
}

/**
 * Limite de cabeças do plano, validado aqui no servidor — a tela sozinha não
 * segura ninguém. Conta só o que está no rebanho (sem vendido/morto), igual
 * ao contador da tela. `entradas` = quantas cabeças passam a contar agora,
 * por fazenda. Devolve a mensagem de erro, ou null se está dentro do plano.
 */
async function verificarLimiteAnimais(
  sql: Sql,
  entradas: Map<string, number>,
): Promise<string | null> {
  for (const [fazendaId, novos] of entradas) {
    if (novos <= 0) continue;
    const fazendas: { plano: string | null; acesso_total: boolean | null }[] =
      await sql`select plano, acesso_total from fazendas where id = ${fazendaId}`;
    const plano = planoDaFazenda(fazendas[0]);
    if (!Number.isFinite(plano.limiteAnimais)) continue;
    const contagem: { n: number }[] = await sql`
      select count(*)::int as n from animais
      where fazenda_id = ${fazendaId}
        and (status is null or status <> all(${STATUS_DE_SAIDA}))`;
    const atuais = contagem[0]?.n ?? 0;
    if (atuais + novos > plano.limiteAnimais) {
      return `O plano ${plano.nome} permite ${plano.limiteAnimais} cabeças e você já tem ${atuais}. Novos cadastros ficam bloqueados até você assinar um plano maior; seus dados continuam todos disponíveis.`;
    }
  }
  return null;
}

/**
 * Plano da fazenda libera o recurso? Devolve a mensagem de bloqueio, ou null
 * se pode. Contas com acesso total (cadastro anterior aos planos) passam.
 */
async function bloqueioDePlano(
  sql: Sql,
  fazendaId: string,
  recurso: RecursoId,
): Promise<string | null> {
  const fazendas: { plano: string | null; acesso_total: boolean | null }[] =
    await sql`select plano, acesso_total from fazendas where id = ${fazendaId}`;
  const plano = planoDaFazenda(fazendas[0]);
  if (planoTemRecurso(plano, recurso)) return null;
  return `Esse recurso faz parte do plano ${planoMinimoDo(recurso).nome}. Seu plano atual (${plano.nome}) não inclui.`;
}

/**
 * Parcelas de um recebimento/pagamento no cartão, iguais em todo o sistema:
 * só vale para cartão, fica entre 1 e MAX_PARCELAS_CARTAO e parcelar (mais de
 * 1x) faz parte do Financeiro completo.
 */
async function parcelasDoCartao(
  sql: Sql,
  fazendaId: string,
  formaPagamento: string | null | undefined,
  parcelas: number | null | undefined,
): Promise<{ parcelas: number | null; erro: string | null }> {
  if (formaPagamento !== "cartao") return { parcelas: null, erro: null };
  const { MAX_PARCELAS_CARTAO } = await import("./parcelamento");
  const n = Math.min(MAX_PARCELAS_CARTAO, Math.max(1, Math.floor(Number(parcelas) || 1)));
  if (n > 1) {
    const bloqueio = await bloqueioDePlano(sql, fazendaId, "financeiroCompleto");
    if (bloqueio) return { parcelas: null, erro: bloqueio };
  }
  return { parcelas: n, erro: null };
}

function contarPorFazenda(linhas: Record<string, unknown>[]): Map<string, number> {
  const mapa = new Map<string, number>();
  for (const l of linhas) {
    const id = String(l["fazenda_id"]);
    mapa.set(id, (mapa.get(id) ?? 0) + 1);
  }
  return mapa;
}

async function verificarBrincosDuplicados(
  sql: Sql,
  entrada: Record<string, unknown>[],
  idExcluido: string | null,
): Promise<string | null> {
  const porFazenda = new Map<string, { brincoOriginal: string; normalizado: string }[]>();
  for (const linha of entrada) {
    const brinco = linha["brinco"];
    const fazendaId = linha["fazenda_id"];
    if (typeof brinco !== "string" || brinco.trim() === "" || typeof fazendaId !== "string")
      continue;
    const lista = porFazenda.get(fazendaId) ?? [];
    lista.push({ brincoOriginal: brinco, normalizado: normalizarBrinco(brinco) });
    porFazenda.set(fazendaId, lista);
  }
  if (porFazenda.size === 0) return null;

  for (const [fazendaId, itens] of porFazenda) {
    const vistos = new Set<string>();
    for (const item of itens) {
      if (vistos.has(item.normalizado)) {
        return `Já existe um animal com o brinco "${item.brincoOriginal}" nesta fazenda.`;
      }
      vistos.add(item.normalizado);
    }

    const existentes: { id: string; brinco: string }[] = await sql`
      select id, brinco from animais
      where fazenda_id = ${fazendaId} and brinco is not null and brinco <> ''
      ${idExcluido ? sql`and id <> ${idExcluido}` : sql``}`;

    for (const existente of existentes) {
      const normalizadoExistente = normalizarBrinco(existente.brinco);
      const bateu = itens.find((item) => item.normalizado === normalizadoExistente);
      if (bateu) {
        return `Já existe um animal com o brinco "${existente.brinco}" nesta fazenda.`;
      }
    }
  }
  return null;
}

async function usuarioIdDaSessao(
  sql: Sql,
  token: string | null | undefined,
): Promise<string | null> {
  if (!token) return null;
  const sessoes: { user_id: string }[] =
    await sql`select user_id from sessoes where token = ${token} limit 1`;
  return sessoes[0]?.user_id ?? null;
}

// Tabelas que o navegador pode acessar (proteção básica).
const TABELAS_PERMITIDAS = new Set([
  "perfis",
  "fazendas",
  "fazenda_membros",
  "animais",
  "manejos",
  "producao_leite",
  "reproducao",
  "financeiro_lancamentos",
  "eventos_agenda",
  "precos_produto",
  "destinacoes_leite",
  "vendas",
  "contas",
  "parcelas",
  "alimentacao_lote",
  "regras_sanitarias",
]);

// destinacoes_leite e vendas têm regras de negócio (destinação não pode
// passar da produção do dia; venda precisa criar o lançamento financeiro
// junto) que o consultar genérico não sabe aplicar — por isso só leitura
// aqui; escrita é só via registrarDestinacaoLeite/registrarVenda abaixo.
// contas/parcelas seguem o mesmo motivo: criar uma conta gera N parcelas
// numa transação, e pagar/cancelar uma parcela recalcula a conta pai —
// escrita só via criarConta/marcarParcelaPaga/cancelarConta abaixo.
// fazenda_membros: só por convite (equipe.functions), que confere o limite do plano.
const TABELAS_SOMENTE_LEITURA = new Set([
  "destinacoes_leite",
  "vendas",
  "contas",
  "parcelas",
  "fazenda_membros",
]);

// ---------------------------------------------------------------------------
// Consulta genérica (espelha o que as telas usam)
// ---------------------------------------------------------------------------

export const consultar = createServerFn({ method: "POST" })
  .inputValidator((dados: PedidoConsulta) => dados)
  .handler(async ({ data: pedido }): Promise<RespostaRemota> => {
    try {
      if (!TABELAS_PERMITIDAS.has(pedido.tabela)) {
        return { data: [], error: { message: "Tabela não permitida." }, count: 0 };
      }
      if (pedido.modo !== "select" && TABELAS_SOMENTE_LEITURA.has(pedido.tabela)) {
        return {
          data: [],
          error: { message: "Use a função específica para alterar esta tabela." },
          count: 0,
        };
      }
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const tabela = pedido.tabela;

      const userId = await usuarioIdDaSessao(sql, pedido.token);
      if (!userId) {
        return { data: [], error: { message: "Não autenticado." }, count: 0 };
      }

      let fazendasDoUsuarioCache: string[] | null = null;
      async function fazendasDoUsuario(): Promise<string[]> {
        if (!fazendasDoUsuarioCache) {
          const linhas: { id: string }[] = await sql`
            select id from fazendas where dono_id = ${userId}
            union
            select fazenda_id as id from fazenda_membros where user_id = ${userId}`;
          fazendasDoUsuarioCache = linhas.map((l) => l.id);
        }
        return fazendasDoUsuarioCache;
      }

      // Fragmento de posse: toda consulta é restrita ao que pertence ao
      // usuário autenticado, mesmo que o navegador não mande esse filtro.
      const fragmentoPosse = (prefixo = ""): any => {
        if (tabela === "perfis") return sql`${sql(`${prefixo}id`)} = ${userId}`;
        // Fazenda: membro só lê (configurações e plano são do dono).
        if (tabela === "fazendas") {
          return pedido.modo === "select"
            ? sql`(${sql(`${prefixo}dono_id`)} = ${userId} or ${sql(`${prefixo}id`)} in (select fazenda_id from fazenda_membros where user_id = ${userId}))`
            : sql`${sql(`${prefixo}dono_id`)} = ${userId}`;
        }
        return sql`${sql(`${prefixo}fazenda_id`)} in (
          select id from fazendas where dono_id = ${userId}
          union
          select fazenda_id from fazenda_membros where user_id = ${userId})`;
      };

      const frag = (f: FiltroRemoto): any => {
        const col = sql(f.coluna);
        switch (f.operador) {
          case "eq":
            return sql`${col} = ${f.valor as any}`;
          case "neq":
            return sql`${col} is distinct from ${f.valor as any}`;
          case "gte":
            return sql`${col} >= ${f.valor as any}`;
          case "lte":
            return sql`${col} <= ${f.valor as any}`;
          case "in":
            return sql`${col} = any(${f.valor as any})`;
          case "notIn":
            return sql`(${col} is null or not (${col} = any(${f.valor as any})))`;
        }
      };
      const montarOnde = (filtros: FiltroRemoto[], prefixo = ""): any =>
        filtros.reduce((acc: any, f) => sql`${acc} and ${frag(f)}`, fragmentoPosse(prefixo));

      const onde = montarOnde(pedido.filtros ?? []);

      // ----- INSERT -----
      if (pedido.modo === "insert") {
        const entrada = Array.isArray(pedido.valores) ? pedido.valores : [pedido.valores ?? {}];
        if (entrada.length === 0) return { data: [], error: null, count: 0 };

        let entradaSegura: Record<string, unknown>[];
        if (tabela === "perfis") {
          entradaSegura = entrada.map((v) => ({ ...v, id: userId }));
        } else if (tabela === "fazendas") {
          // Fazenda nasce só no cadastro (função própria). Criar fazendas
          // extras por aqui driblaria o limite de cabeças de cada plano.
          return {
            data: [],
            error: { message: "Fazendas são criadas no cadastro da conta." },
            count: 0,
          };
        } else {
          const idsPermitidos = await fazendasDoUsuario();
          const invalida = entrada.some(
            (v) => !idsPermitidos.includes(String((v as Record<string, unknown>)["fazenda_id"])),
          );
          if (invalida) return { data: [], error: { message: "Fazenda inválida." }, count: 0 };
          entradaSegura = entrada as Record<string, unknown>[];
          // Quem lançou: base dos "atendimentos" no relatório do veterinário.
          if (tabela === "manejos" || tabela === "reproducao") {
            entradaSegura = entradaSegura.map((v) => ({ ...v, criado_por: userId }));
          }
        }

        if (tabela === "financeiro_lancamentos") {
          // Parcelamento no cartão faz parte do Financeiro completo.
          const fazendasParceladas = new Set(
            entradaSegura
              .filter((v) => Number(v["parcelas"] ?? 0) > 1)
              .map((v) => String(v["fazenda_id"])),
          );
          for (const fid of fazendasParceladas) {
            const bloqueio = await bloqueioDePlano(sql, fid, "financeiroCompleto");
            if (bloqueio) return { data: [], error: { message: bloqueio }, count: 0 };
          }
        }
        if (tabela === "animais") {
          const erroBrinco = await verificarBrincosDuplicados(sql, entradaSegura, null);
          if (erroBrinco) return { data: [], error: { message: erroBrinco }, count: 0 };
          const erroLimite = await verificarLimiteAnimais(
            sql,
            contarPorFazenda(
              entradaSegura.filter(
                (v) => !STATUS_DE_SAIDA.includes(String(v["status"] ?? "ativo")),
              ),
            ),
          );
          if (erroLimite) return { data: [], error: { message: erroLimite }, count: 0 };
        }

        const criadas: any[] =
          await sql`insert into ${sql(tabela)} ${sql(entradaSegura as any)} returning *`;
        return { data: normalizarLinhas(criadas), error: null, count: criadas.length };
      }

      // ----- UPDATE -----
      if (pedido.modo === "update") {
        const valoresAtualizacao: Record<string, unknown> = { ...(pedido.valores as any) };
        if (tabela === "perfis") delete valoresAtualizacao["id"];
        if (tabela === "fazendas") {
          delete valoresAtualizacao["dono_id"];
          delete valoresAtualizacao["plano"];
          delete valoresAtualizacao["acesso_total"];
          if (Object.keys(valoresAtualizacao).length === 0) {
            return { data: [], error: { message: "Nada para atualizar." }, count: 0 };
          }
        }
        if (tabela !== "perfis" && tabela !== "fazendas" && "fazenda_id" in valoresAtualizacao) {
          const idsPermitidos = await fazendasDoUsuario();
          if (!idsPermitidos.includes(String(valoresAtualizacao["fazenda_id"]))) {
            return { data: [], error: { message: "Fazenda inválida." }, count: 0 };
          }
        }
        if (
          tabela === "financeiro_lancamentos" &&
          Number(valoresAtualizacao["parcelas"] ?? 0) > 1
        ) {
          const alvos: { fazenda_id: string }[] =
            await sql`select distinct fazenda_id from financeiro_lancamentos where ${onde}`;
          for (const a of alvos) {
            const bloqueio = await bloqueioDePlano(sql, a.fazenda_id, "financeiroCompleto");
            if (bloqueio) return { data: [], error: { message: bloqueio }, count: 0 };
          }
        }
        if (
          tabela === "animais" &&
          typeof valoresAtualizacao["brinco"] === "string" &&
          (valoresAtualizacao["brinco"] as string).trim() !== ""
        ) {
          const alvos: { id: string; fazenda_id: string }[] =
            await sql`select id, fazenda_id from animais where ${onde}`;
          for (const alvo of alvos) {
            const erroBrinco = await verificarBrincosDuplicados(
              sql,
              [{ fazenda_id: alvo.fazenda_id, brinco: valoresAtualizacao["brinco"] }],
              alvo.id,
            );
            if (erroBrinco) return { data: [], error: { message: erroBrinco }, count: 0 };
          }
        }

        if (tabela === "financeiro_lancamentos") {
          const erroVenda = await lancamentoDeVenda(sql, onde);
          if (erroVenda) return { data: [], error: { message: erroVenda }, count: 0 };
        }

        // Trazer de volta pro rebanho um animal vendido/morto também ocupa
        // uma vaga do plano.
        if (
          tabela === "animais" &&
          typeof valoresAtualizacao["status"] === "string" &&
          !STATUS_DE_SAIDA.includes(valoresAtualizacao["status"])
        ) {
          const reativados: { fazenda_id: string }[] = await sql`
            select fazenda_id from animais
            where ${onde} and status = any(${STATUS_DE_SAIDA})`;
          const erroLimite = await verificarLimiteAnimais(sql, contarPorFazenda(reativados));
          if (erroLimite) return { data: [], error: { message: erroLimite }, count: 0 };
        }

        const atualizadas: any[] = await sql`
          update ${sql(tabela)} set ${sql(valoresAtualizacao as any)}, updated_at = now()
          where ${onde} returning *`;
        return { data: normalizarLinhas(atualizadas), error: null, count: atualizadas.length };
      }

      // ----- DELETE -----
      if (pedido.modo === "delete") {
        if (tabela === "financeiro_lancamentos") {
          const erroVenda = await lancamentoDeVenda(sql, onde);
          if (erroVenda) return { data: [], error: { message: erroVenda }, count: 0 };
        }
        await sql`delete from ${sql(tabela)} where ${onde}`;
        return { data: [], error: null, count: 0 };
      }

      // ----- SELECT -----
      const colunas = pedido.colunas ?? "*";
      const ordenacao = pedido.ordenacao;
      const limite = pedido.limite != null ? sql`limit ${pedido.limite}` : sql``;

      if (pedido.apenasContagem) {
        const total: any[] = await sql`select count(*)::int as n from ${sql(tabela)} where ${onde}`;
        return { data: null, error: null, count: Number(total[0]?.["n"] ?? 0) };
      }

      let linhas: any[];
      if (colunas.includes("animais(")) {
        // Relação simples usada no app: traz o nome do animal junto.
        const ondeJoin = montarOnde(
          (pedido.filtros ?? []).map((f) => ({ ...f, coluna: `t.${f.coluna}` })),
          "t.",
        );
        const ordemJoin = ordenacao
          ? sql`order by ${sql(`t.${ordenacao.coluna}`)} ${ordenacao.asc ? sql`asc` : sql`desc`} nulls last`
          : sql``;
        const brutas: any[] = await sql`
          select t.*, a.nome as animal_nome, a.mae as animal_mae, a.pai as animal_pai,
            a.nascimento as animal_nascimento, a.categoria as animal_categoria
          from ${sql(tabela)} t
          left join animais a on a.id = t.animal_id
          where ${ondeJoin} ${ordemJoin} ${limite}`;
        linhas = brutas.map((l) => {
          const {
            animal_nome,
            animal_mae,
            animal_pai,
            animal_nascimento,
            animal_categoria,
            ...resto
          } = l;
          return {
            ...resto,
            animais: animal_nome
              ? {
                  nome: animal_nome,
                  mae: animal_mae,
                  pai: animal_pai,
                  nascimento: animal_nascimento,
                  categoria: animal_categoria,
                }
              : null,
          };
        });
      } else {
        const ordem = ordenacao
          ? sql`order by ${sql(ordenacao.coluna)} ${ordenacao.asc ? sql`asc` : sql`desc`} nulls last`
          : sql``;
        if (colunas === "*" || colunas.trim() === "") {
          linhas = await sql`select * from ${sql(tabela)} where ${onde} ${ordem} ${limite}`;
        } else {
          const lista = colunas
            .split(",")
            .map((c) => c.trim())
            .filter((c) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(c));
          linhas = await sql`
            select ${sql(lista.length ? lista : ["*"])} from ${sql(tabela)}
            where ${onde} ${ordem} ${limite}`;
        }
      }

      linhas = normalizarLinhas(linhas);
      const total = linhas.length;

      if (pedido.umUnico) {
        const primeiro = linhas[0] ?? null;
        if (!primeiro && pedido.umUnico === "single") {
          return { data: null, error: { message: "Nenhum registro encontrado." }, count: 0 };
        }
        return { data: primeiro, error: null, count: total };
      }

      return { data: linhas, error: null, count: total };
    } catch (erro) {
      return {
        data: [],
        error: { message: erro instanceof Error ? erro.message : "Erro no banco" },
        count: 0,
      };
    }
  });

// ---------------------------------------------------------------------------
// Autenticação (senha com scrypt em senha.server, sessão por token)
// ---------------------------------------------------------------------------

async function hashComPepper(prefixo: string, texto: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${prefixo}${texto}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hashCodigo(codigo: string): Promise<string> {
  return hashComPepper("mcd:verificacao:", codigo);
}

function paraSessao(u: any) {
  return {
    id: u["id"] as string,
    email: u["email"] as string,
    user_metadata: { nome: u["nome"] ?? null, objetivo: u["objetivo"] ?? null },
  };
}

// ---------------------------------------------------------------------------
// Verificação de e-mail por código de 6 dígitos
// ---------------------------------------------------------------------------

const DURACAO_CODIGO_MS = 10 * 60 * 1000;
const COOLDOWN_REENVIO_MS = 60 * 1000;
const MAX_TENTATIVAS_CODIGO = 5;

function gerarCodigo(): string {
  // CSPRNG dígito a dígito. O leve viés de módulo (256 não é múltiplo de 10)
  // não importa aqui: o que protege o código é o limite de tentativas e a
  // expiração, não a uniformidade estatística dos dígitos.
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => b % 10).join("");
}

/**
 * Cadastro só vira usuário de verdade (linha em `usuarios`) depois que o
 * código é confirmado. Até lá, tudo fica em `cadastros_pendentes` — assim
 * quem nunca confirma o e-mail não "reserva" o endereço para sempre nem
 * aparece como usuário real no banco.
 */
async function statusCodigoPendente(
  sql: Sql,
  email: string,
): Promise<{ nome: string | null; expira_em: Date; enviado_em: Date } | null> {
  const linhas: { nome: string | null; expira_em: Date; enviado_em: Date }[] = await sql`
    select nome, expira_em, enviado_em from cadastros_pendentes where email = ${email}`;
  return linhas[0] ?? null;
}

/** Gera um código novo para um cadastro pendente já existente e reenvia por e-mail. */
async function enviarNovoCodigoPendente(
  sql: Sql,
  pendente: { email: string; nome: string | null },
): Promise<string> {
  const codigo = gerarCodigo();
  const codigoHash = await hashCodigo(codigo);
  const expiraEm = new Date(Date.now() + DURACAO_CODIGO_MS);
  await sql`
    update cadastros_pendentes set
      codigo_hash = ${codigoHash}, tentativas = 0, expira_em = ${expiraEm}, enviado_em = now()
    where email = ${pendente.email}`;
  const { enviarCodigoPorEmail } = await import("./email.server");
  await enviarCodigoPorEmail({ to: pendente.email, nome: pendente.nome, codigo });
  return expiraEm.toISOString();
}

export const cadastrar = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      email: string;
      senha: string;
      nome?: string | null;
      objetivo?: string | null;
      nomeFazenda: string;
      cidade?: string | null;
      estado?: string | null;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const email = data.email.trim().toLowerCase();
      if (data.senha.length < 8) {
        return {
          data: { user: null, session: null },
          error: { message: "Password should be at least 8 characters" },
        };
      }

      const existentes: { id: string; email_verificado: boolean }[] = await sql`
        select id, email_verificado from usuarios where email = ${email} limit 1`;
      const existente = existentes[0];
      if (existente) {
        if (existente.email_verificado) {
          return {
            data: { user: null, session: null },
            error: { message: "User already registered" },
          };
        }
        // Conta de um cadastro antigo que nunca confirmou o e-mail: libera o
        // endereço para recomeçar em vez de deixar essa conta "fantasma"
        // travando o cadastro para sempre.
        await sql`delete from usuarios where id = ${existente.id}`;
      }

      const { gerarHashSenha } = await import("./senha.server");
      const senhaHash = await gerarHashSenha(data.senha);
      const nome = data.nome ?? null;
      const objetivo = data.objetivo ?? null;
      const codigo = gerarCodigo();
      const codigoHash = await hashCodigo(codigo);
      const expiraEmData = new Date(Date.now() + DURACAO_CODIGO_MS);

      await sql`
        insert into cadastros_pendentes (
          email, senha_hash, nome, objetivo, nome_fazenda, cidade, estado,
          codigo_hash, tentativas, expira_em, enviado_em
        )
        values (
          ${email}, ${senhaHash}, ${nome}, ${objetivo}, ${data.nomeFazenda},
          ${data.cidade ?? null}, ${data.estado ?? null},
          ${codigoHash}, 0, ${expiraEmData}, now()
        )
        on conflict (email) do update set
          senha_hash = excluded.senha_hash,
          nome = excluded.nome,
          objetivo = excluded.objetivo,
          nome_fazenda = excluded.nome_fazenda,
          cidade = excluded.cidade,
          estado = excluded.estado,
          codigo_hash = excluded.codigo_hash,
          tentativas = 0,
          expira_em = excluded.expira_em,
          enviado_em = now()`;

      let avisoEmail = false;
      try {
        const { enviarCodigoPorEmail } = await import("./email.server");
        await enviarCodigoPorEmail({ to: email, nome, codigo });
      } catch (erroEnvio) {
        console.error(erroEnvio);
        avisoEmail = true;
      }

      return {
        data: {
          user: null,
          session: null,
          precisaVerificar: true,
          email,
          expiraEm: expiraEmData.toISOString(),
          avisoEmail,
        },
        error: null,
      };
    } catch (erro) {
      return {
        data: { user: null, session: null },
        error: { message: erro instanceof Error ? erro.message : "Erro no cadastro" },
      };
    }
  });

export const entrar = createServerFn({ method: "POST" })
  .inputValidator((dados: { email: string; senha: string }) => dados)
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const email = data.email.trim().toLowerCase();
      const { conferirSenha, gerarHashSenha, gastarTempoDeConferencia } =
        await import("./senha.server");
      const encontrados: any[] = await sql`
        select id, email, nome, objetivo, email_verificado, senha_hash from usuarios
        where email = ${email} limit 1`;
      const conferido = encontrados[0]
        ? await conferirSenha(data.senha, encontrados[0]["senha_hash"])
        : null;
      const usuario = conferido?.ok ? encontrados[0] : undefined;

      if (!usuario) {
        // Sem conta confirmada com essa senha — mas pode existir um
        // cadastro pendente (ainda não virou usuário de verdade).
        const pendentes: {
          email: string;
          nome: string | null;
          expira_em: Date;
          enviado_em: Date;
          senha_hash: string;
        }[] = await sql`
            select email, nome, expira_em, enviado_em, senha_hash from cadastros_pendentes
            where email = ${email} limit 1`;
        // E-mail sem conta nem cadastro: gasta o mesmo tempo, para a resposta
        // não denunciar quais e-mails têm conta.
        if (!encontrados[0] && !pendentes[0]) await gastarTempoDeConferencia(data.senha);
        const pendente =
          pendentes[0] && (await conferirSenha(data.senha, pendentes[0].senha_hash)).ok
            ? pendentes[0]
            : undefined;
        if (!pendente) {
          return {
            data: { user: null, session: null },
            error: { message: "Invalid login credentials" },
          };
        }
        let expiraEm: string | null = null;
        let avisoEnvio = false;
        try {
          const dentroCooldown =
            Date.now() - new Date(pendente.enviado_em).getTime() < COOLDOWN_REENVIO_MS;
          expiraEm = dentroCooldown
            ? new Date(pendente.expira_em).toISOString()
            : await enviarNovoCodigoPendente(sql, { email: pendente.email, nome: pendente.nome });
        } catch (erroEnvio) {
          console.error(erroEnvio);
          avisoEnvio = true;
        }
        return {
          data: { user: null, session: null },
          error: {
            message: "Confirme seu e-mail para entrar.",
            code: "email_nao_verificado",
            email: pendente.email,
            expiraEm,
            avisoEnvio,
          },
        };
      }

      if (!usuario["email_verificado"]) {
        // Sobra de um cadastro antigo (de antes desta correção) que ficou
        // como usuário real sem confirmar o e-mail. Libera o endereço para
        // um cadastro novo em vez de deixar essa conta travada.
        await sql`delete from usuarios where id = ${usuario["id"]}`;
        return {
          data: { user: null, session: null },
          error: {
            message:
              "Esse cadastro não foi concluído. Cadastre-se novamente para receber um novo código.",
            code: "cadastro_incompleto",
          },
        };
      }

      // Senha antiga (SHA-256 sem sal): refaz em scrypt agora que temos o texto.
      if (conferido?.atualizar) {
        await sql`update usuarios set senha_hash = ${await gerarHashSenha(data.senha)},
                  updated_at = now() where id = ${usuario["id"]}`;
      }
      const token = crypto.randomUUID();
      await sql`insert into sessoes (token, user_id) values (${token}, ${usuario["id"]})`;
      const { registrarAcesso } = await import("./acesso.server");
      await registrarAcesso(sql, { userId: usuario["id"], email, evento: "login" });
      const user = paraSessao(usuario);
      return { data: { user, session: { user, access_token: token } }, error: null };
    } catch (erro) {
      return {
        data: { user: null, session: null },
        error: { message: erro instanceof Error ? erro.message : "Erro ao entrar" },
      };
    }
  });

export const enviarCodigoVerificacao = createServerFn({ method: "POST" })
  .inputValidator((dados: { email: string }) => dados)
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const email = data.email.trim().toLowerCase();

      // Resposta neutra quando a conta já está verificada — não confirma
      // nem nega a existência da conta pro navegador.
      const verificados: any[] =
        await sql`select id from usuarios where email = ${email} and email_verificado limit 1`;
      if (verificados.length > 0) {
        return { data: { enviado: true, expiraEm: null }, error: null };
      }

      const pendente = await statusCodigoPendente(sql, email);
      // Resposta neutra também quando não existe cadastro pendente algum.
      if (!pendente) {
        return { data: { enviado: true, expiraEm: null }, error: null };
      }

      const passados = Date.now() - new Date(pendente.enviado_em).getTime();
      if (passados < COOLDOWN_REENVIO_MS) {
        return {
          data: null,
          error: {
            message: "Aguarde um pouco para pedir outro código.",
            code: "aguardar",
            aguardarSegundos: Math.ceil((COOLDOWN_REENVIO_MS - passados) / 1000),
          },
        };
      }

      const expiraEm = await enviarNovoCodigoPendente(sql, { email, nome: pendente.nome });
      return { data: { enviado: true, expiraEm }, error: null };
    } catch (erro) {
      return {
        data: null,
        error: {
          message: erro instanceof Error ? erro.message : "Não conseguimos reenviar agora.",
        },
      };
    }
  });

export const verificarCodigoEmail = createServerFn({ method: "POST" })
  .inputValidator((dados: { email: string; codigo: string }) => dados)
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const email = data.email.trim().toLowerCase();
      const codigo = data.codigo.trim();

      const verificados: any[] =
        await sql`select id from usuarios where email = ${email} and email_verificado limit 1`;
      if (verificados.length > 0) {
        return {
          data: { user: null, session: null },
          error: {
            message: "Este e-mail já foi confirmado. Faça login normalmente.",
            code: "ja_verificado",
          },
        };
      }

      type Resultado =
        | { tipo: "sem_codigo" }
        | { tipo: "expirado" }
        | { tipo: "muitas_tentativas" }
        | { tipo: "codigo_errado"; restantes: number }
        | {
            tipo: "ok";
            usuario: { id: string; email: string; nome: string | null; objetivo: string | null };
          };

      const resultado: Resultado = await sql.begin(async (tx) => {
        const linhas: {
          senha_hash: string;
          nome: string | null;
          objetivo: string | null;
          nome_fazenda: string;
          cidade: string | null;
          estado: string | null;
          codigo_hash: string;
          tentativas: number;
          expira_em: Date;
        }[] = await tx`
          select senha_hash, nome, objetivo, nome_fazenda, cidade, estado, codigo_hash, tentativas, expira_em
          from cadastros_pendentes where email = ${email} for update`;
        const pendente = linhas[0];
        if (!pendente) return { tipo: "sem_codigo" };
        if (new Date(pendente.expira_em).getTime() < Date.now()) return { tipo: "expirado" };
        if (pendente.tentativas >= MAX_TENTATIVAS_CODIGO) return { tipo: "muitas_tentativas" };

        const hashRecebido = await hashCodigo(codigo);
        if (hashRecebido !== pendente.codigo_hash) {
          const novasTentativas = pendente.tentativas + 1;
          await tx`update cadastros_pendentes set tentativas = ${novasTentativas} where email = ${email}`;
          if (novasTentativas >= MAX_TENTATIVAS_CODIGO) return { tipo: "muitas_tentativas" };
          return { tipo: "codigo_errado", restantes: MAX_TENTATIVAS_CODIGO - novasTentativas };
        }

        const usuarios: {
          id: string;
          email: string;
          nome: string | null;
          objetivo: string | null;
        }[] = await tx`
          insert into usuarios (email, senha_hash, nome, objetivo, email_verificado)
          values (${email}, ${pendente.senha_hash}, ${pendente.nome}, ${pendente.objetivo}, true)
          returning id, email, nome, objetivo`;
        const usuario = usuarios[0]!;
        await tx`
          insert into perfis (id, nome, email, objetivo)
          values (${usuario.id}, ${pendente.nome}, ${email}, ${pendente.objetivo})
          on conflict (id) do nothing`;
        // atividades null (em vez do default) é de propósito: é o sinal pra
        // fazenda nova mostrar a tela de "escolha sua atividade" uma vez só
        // — fazenda já existente nunca passa por esse insert.
        await tx`
          insert into fazendas (nome, cidade, estado, dono_id, atividades)
          values (${pendente.nome_fazenda}, ${pendente.cidade}, ${pendente.estado}, ${usuario.id}, null)`;
        await tx`delete from cadastros_pendentes where email = ${email}`;
        return { tipo: "ok", usuario };
      });

      if (resultado.tipo === "sem_codigo") {
        return {
          data: { user: null, session: null },
          error: { message: "Código inválido ou expirado.", code: "codigo_invalido" },
        };
      }
      if (resultado.tipo === "expirado") {
        return {
          data: { user: null, session: null },
          error: { message: "Esse código expirou. Peça um novo.", code: "codigo_expirado" },
        };
      }
      if (resultado.tipo === "muitas_tentativas") {
        return {
          data: { user: null, session: null },
          error: {
            message: "Muitas tentativas erradas. Peça um novo código.",
            code: "muitas_tentativas",
          },
        };
      }
      if (resultado.tipo === "codigo_errado") {
        return {
          data: { user: null, session: null },
          error: {
            message: "Código incorreto.",
            code: "codigo_incorreto",
            tentativasRestantes: resultado.restantes,
          },
        };
      }

      const token = crypto.randomUUID();
      await sql`insert into sessoes (token, user_id) values (${token}, ${resultado.usuario.id})`;
      const { registrarAcesso } = await import("./acesso.server");
      await registrarAcesso(sql, {
        userId: resultado.usuario.id,
        email: resultado.usuario.email,
        evento: "cadastro",
      });
      const user = paraSessao(resultado.usuario);
      return { data: { user, session: { user, access_token: token } }, error: null };
    } catch (erro) {
      return {
        data: { user: null, session: null },
        error: { message: erro instanceof Error ? erro.message : "Erro ao verificar o código." },
      };
    }
  });

export const usuarioAtual = createServerFn({ method: "POST" })
  .inputValidator((dados: { token: string | null }) => dados)
  .handler(async ({ data }) => {
    if (!data.token) return { data: { user: null }, error: null };
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const usuarios: any[] = await sql`
        select u.id, u.email, u.nome, u.objetivo
        from sessoes s join usuarios u on u.id = s.user_id
        where s.token = ${data.token} limit 1`;
      const usuario = usuarios[0];
      if (usuario) {
        const { registrarAcesso } = await import("./acesso.server");
        await registrarAcesso(sql, { userId: usuario.id, email: usuario.email, evento: "uso" });
      }
      return { data: { user: usuario ? paraSessao(usuario) : null }, error: null };
    } catch (erro) {
      return {
        data: { user: null },
        error: { message: erro instanceof Error ? erro.message : "Erro de sessão" },
      };
    }
  });

export const sair = createServerFn({ method: "POST" })
  .inputValidator((dados: { token: string | null; escopo?: "local" | "global" }) => dados)
  .handler(async ({ data }) => {
    if (data.token) {
      try {
        const { conexao } = await import("./pg.server");
        const sql = await conexao();
        const quem = await usuarioIdDaSessao(sql, data.token);
        if (quem) {
          const { registrarAcesso } = await import("./acesso.server");
          await registrarAcesso(sql, {
            userId: quem,
            evento: data.escopo === "global" ? "logout_todos" : "logout",
          });
        }
        if (data.escopo === "global") {
          // "Sair de todos os aparelhos": apaga todas as sessões do usuário,
          // não só a que fez a chamada.
          const userId = await usuarioIdDaSessao(sql, data.token);
          if (userId) {
            await sql`delete from sessoes where user_id = ${userId}`;
            // Os celulares com o app também param de receber os avisos da conta.
            await sql`delete from push_aparelhos_app where user_id = ${userId}`;
          } else {
            await sql`delete from sessoes where token = ${data.token}`;
          }
        } else {
          await sql`delete from sessoes where token = ${data.token}`;
        }
      } catch {
        // ignorar — sair sempre funciona no navegador
      }
    }
    return { error: null };
  });

export const atualizarUsuario = createServerFn({ method: "POST" })
  .inputValidator((dados: { token: string | null; password?: string; email?: string }) => dados)
  .handler(async ({ data }) => {
    if (!data.token) return { data: { user: null }, error: { message: "Sem sessão ativa." } };
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const sessoes: any[] =
        await sql`select user_id from sessoes where token = ${data.token} limit 1`;
      const sessao = sessoes[0];
      if (!sessao) return { data: { user: null }, error: { message: "Sem sessão ativa." } };
      const { registrarAcesso } = await import("./acesso.server");
      if (data.password) {
        const { gerarHashSenha } = await import("./senha.server");
        const senhaHash = await gerarHashSenha(data.password);
        await sql`update usuarios set senha_hash = ${senhaHash}, updated_at = now() where id = ${sessao["user_id"]}`;
        await registrarAcesso(sql, { userId: sessao["user_id"], evento: "troca_senha" });
      }
      if (data.email) {
        await sql`update usuarios set email = ${data.email.trim().toLowerCase()}, updated_at = now() where id = ${sessao["user_id"]}`;
        await registrarAcesso(sql, {
          userId: sessao["user_id"],
          email: data.email.trim().toLowerCase(),
          evento: "troca_email",
        });
      }
      const usuarios: any[] =
        await sql`select id, email, nome, objetivo from usuarios where id = ${sessao["user_id"]}`;
      const usuario = usuarios[0];
      return { data: { user: usuario ? paraSessao(usuario) : null }, error: null };
    } catch (erro) {
      return {
        data: { user: null },
        error: { message: erro instanceof Error ? erro.message : "Erro ao atualizar" },
      };
    }
  });

export const excluirConta = createServerFn({ method: "POST" })
  .inputValidator((dados: { token: string | null }) => dados)
  .handler(async ({ data }) => {
    if (!data.token) return { ok: true };
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const sessoes: any[] =
        await sql`select user_id from sessoes where token = ${data.token} limit 1`;
      const sessao = sessoes[0];
      if (sessao) {
        // O registro de acesso fica (obrigação legal de 6 meses); o resto sai.
        const dono: { email: string }[] =
          await sql`select email from usuarios where id = ${sessao["user_id"]}`;
        const { registrarAcesso } = await import("./acesso.server");
        await registrarAcesso(sql, {
          userId: sessao["user_id"],
          email: dono[0]?.email ?? null,
          evento: "exclusao_conta",
        });
        // O cascade apaga perfil, sessões, fazendas e tudo que é da fazenda.
        await sql`delete from usuarios where id = ${sessao["user_id"]}`;
      }
      return { ok: true };
    } catch (erro) {
      return { ok: false, message: erro instanceof Error ? erro.message : "Erro ao excluir" };
    }
  });

// ---------------------------------------------------------------------------
// Leite: preço vigente, destinação da produção e vendas
// ---------------------------------------------------------------------------

async function fazendaDoUsuario(
  sql: Sql,
  token: string | null | undefined,
  fazendaId: string,
): Promise<string | null> {
  const userId = await usuarioIdDaSessao(sql, token);
  if (!userId) return null;
  // Dono ou membro (veterinário/colaborador convidado) da fazenda.
  const fazendas: { id: string }[] = await sql`
    select f.id from fazendas f
    where f.id = ${fazendaId}
      and (f.dono_id = ${userId}
        or exists (select 1 from fazenda_membros m where m.fazenda_id = f.id and m.user_id = ${userId}))
    limit 1`;
  return fazendas[0] ? userId : null;
}

/**
 * Registra (substituindo o que já existia) a destinação da produção de leite
 * de um dia. Bloqueia se a soma dos destinos passar do total produzido —
 * essa é a trava que evita contar como receita leite que nunca foi vendido.
 */
export const registrarDestinacaoLeite = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      data: string;
      destinos: { destino: string; quantidade: number; observacoes?: string | null }[];
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }

      const destinosValidos = data.destinos.filter((d) => d.quantidade > 0);
      // Leite já usado em fabricação de derivado (linhas com producao_id)
      // não vem da tela: continua valendo e entra na soma.
      const fabricacao: { total: string | null }[] = await sql`
        select sum(quantidade) as total from destinacoes_leite
        where fazenda_id = ${data.fazendaId} and data = ${data.data} and producao_id is not null`;
      const totalDestinado =
        destinosValidos.reduce((soma, d) => soma + d.quantidade, 0) +
        Number(fabricacao[0]?.total ?? 0);

      // Só leite conta como produção — queijo em kg não é litro de leite.
      const producao: { total: string | null }[] = await sql`
        select sum(litros) as total from producao_leite
        where fazenda_id = ${data.fazendaId} and data = ${data.data}
          and coalesce(produto, 'leite') = 'leite'`;
      const totalProduzido = Number(producao[0]?.total ?? 0);

      if (totalDestinado > totalProduzido + 0.001) {
        return {
          data: null,
          error: {
            message: `A soma dos destinos (${totalDestinado}L) não pode passar da produção do dia (${totalProduzido}L).`,
            code: "destinacao_excede_producao",
          },
        };
      }

      const linhas = await sql.begin(async (tx) => {
        await tx`
          delete from destinacoes_leite
          where fazenda_id = ${data.fazendaId} and data = ${data.data} and producao_id is null`;
        if (destinosValidos.length === 0) return [];
        const entradas = destinosValidos.map((d) => ({
          fazenda_id: data.fazendaId,
          data: data.data,
          destino: d.destino,
          quantidade: d.quantidade,
          observacoes: d.observacoes ?? null,
        }));
        return await tx`insert into destinacoes_leite ${tx(entradas as any)} returning *`;
      });

      return { data: normalizarLinhas(linhas) as any, error: null };
    } catch (erro) {
      return {
        data: null,
        error: { message: erro instanceof Error ? erro.message : "Erro ao registrar destinação." },
      };
    }
  });

/**
 * Fabricação de um derivado (queijo, manteiga...): grava a produção do
 * derivado e, se informado, o leite usado como destinação "derivados" do
 * mesmo dia — ligada à fabricação, então excluir uma apaga a outra. O leite
 * usado não pode passar do leite ainda sem destino naquele dia.
 */
export const registrarFabricacaoDerivado = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      produto: string;
      data: string;
      quantidade: number;
      leiteUsado?: number | null;
      custoInsumos?: number | null;
      observacoes?: string | null;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      if (Number(data.custoInsumos ?? 0) < 0) {
        return { data: null, error: { message: "O custo não pode ser negativo." } };
      }
      if (!DERIVADOS_VALIDOS.has(data.produto)) {
        return { data: null, error: { message: "Escolha um derivado." } };
      }
      if (!(data.quantidade > 0)) {
        return { data: null, error: { message: "Informe a quantidade produzida." } };
      }
      const leite = Number(data.leiteUsado ?? 0);
      if (leite < 0) {
        return { data: null, error: { message: "O leite usado não pode ser negativo." } };
      }

      const linha = await sql.begin(async (tx) => {
        if (leite > 0) {
          const producao: { total: string | null }[] = await tx`
            select sum(litros) as total from producao_leite
            where fazenda_id = ${data.fazendaId} and data = ${data.data}
              and coalesce(produto, 'leite') = 'leite'`;
          const destinado: { total: string | null }[] = await tx`
            select sum(quantidade) as total from destinacoes_leite
            where fazenda_id = ${data.fazendaId} and data = ${data.data}`;
          const disponivel = Number(producao[0]?.total ?? 0) - Number(destinado[0]?.total ?? 0);
          if (leite > disponivel + 0.001) {
            const livre = Math.max(0, Math.round(disponivel * 10) / 10);
            throw new Error(
              `Nesse dia só há ${livre.toLocaleString("pt-BR")} L de leite sem destino. Registre a ordenha do dia antes ou ajuste o leite usado.`,
            );
          }
        }
        const criadas: { id: string }[] = await tx`
          insert into producao_leite (fazenda_id, data, litros, produto, observacoes)
          values (${data.fazendaId}, ${data.data}, ${data.quantidade}, ${data.produto},
                  ${data.observacoes?.trim() || null})
          returning *`;
        const producao = criadas[0]!;
        if (leite > 0) {
          await tx`
            insert into destinacoes_leite (fazenda_id, data, destino, quantidade, observacoes, producao_id)
            values (${data.fazendaId}, ${data.data}, 'derivados', ${leite},
                    ${rotuloProduto(data.produto)}, ${producao.id})`;
        }
        // Insumos (coalho, sal, embalagem...) viram despesa ligada à
        // fabricação: excluir a fabricação apaga a despesa junto.
        const custo = Math.round(Number(data.custoInsumos ?? 0) * 100) / 100;
        if (custo > 0) {
          await tx`
            insert into financeiro_lancamentos
              (fazenda_id, tipo, descricao, valor, data, categoria, producao_id)
            values (${data.fazendaId}, 'despesa',
                    ${`Insumos — fabricação de ${rotuloProduto(data.produto).toLowerCase()}`},
                    ${custo}, ${data.data}, 'outro', ${producao.id})`;
        }
        return producao;
      });

      return { data: { id: linha.id }, error: null };
    } catch (erro) {
      return {
        data: null,
        error: {
          message: erro instanceof Error ? erro.message : "Erro ao registrar a fabricação.",
        },
      };
    }
  });

/**
 * Registra uma venda e já cria o lançamento financeiro correspondente
 * (status "a_receber"), num só passo — é assim que a receita do leite
 * "conversa" com o financeiro.
 */
export const registrarVenda = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      produto?: string;
      quantidade: number;
      unidade?: string;
      precoUnitario: number;
      comprador?: string | null;
      data: string;
      // Sem informar, mantém o comportamento de sempre: nasce "a receber".
      pago?: boolean;
      formaPagamento?: string;
      // Só relevante pra forma de pagamento "cartao" — as outras não parcelam.
      parcelas?: number | null;
      // Venda de um animal específico (Engorda): marca ele como vendido na
      // mesma transação da venda — ou tudo persiste, ou nada persiste.
      animalId?: string | undefined;
      pesoAtualizado?: number;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      if (data.quantidade <= 0 || data.precoUnitario <= 0) {
        return {
          data: null,
          error: { message: "Quantidade e preço precisam ser maiores que zero." },
        };
      }

      const produto = data.produto ?? "leite";
      // Comprador é obrigatório só pra leite — a venda de gado (Engorda) continua opcional.
      if (produto === "leite" && !data.comprador?.trim()) {
        return {
          data: null,
          error: { message: "Informe o comprador para registrar esta venda." },
        };
      }
      const unidade = data.unidade ?? "litro";
      const valorTotal = Math.round(data.quantidade * data.precoUnitario * 100) / 100;
      const derivado = DERIVADOS_VALIDOS.has(produto);
      const nomeProduto = derivado ? rotuloProduto(produto).toLowerCase() : produto;
      const descricao = `Venda de ${nomeProduto}${data.comprador ? ` — ${data.comprador}` : ""}`;
      const categoria = derivado ? "venda_derivados" : `venda_${produto}`;
      const status = data.pago ? "recebido" : "a_receber";
      const formaPagamento = data.pago ? (data.formaPagamento ?? "dinheiro") : "dinheiro";
      const cartao = await parcelasDoCartao(
        sql,
        data.fazendaId,
        data.pago ? formaPagamento : null,
        data.parcelas,
      );
      if (cartao.erro) return { data: null, error: { message: cartao.erro } };
      const parcelas = cartao.parcelas;

      const venda = await sql.begin(async (tx) => {
        const financeiros: { id: string }[] = await tx`
          insert into financeiro_lancamentos (fazenda_id, tipo, descricao, valor, data, categoria, status, forma_pagamento, parcelas)
          values (${data.fazendaId}, 'receita', ${descricao}, ${valorTotal}, ${data.data}, ${categoria}, ${status}, ${formaPagamento}, ${parcelas})
          returning id`;
        const financeiroId = financeiros[0]!.id;

        const vendas: any[] = await tx`
          insert into vendas (
            fazenda_id, produto, quantidade, unidade, preco_unitario, valor_total, comprador, data, financeiro_id, animal_id,
            animais_ids, status_anterior
          )
          values (
            ${data.fazendaId}, ${produto}, ${data.quantidade}, ${unidade}, ${data.precoUnitario},
            ${valorTotal}, ${data.comprador ?? null}, ${data.data}, ${financeiroId}, ${data.animalId ?? null},
            ${data.animalId ? [data.animalId] : null}, ${data.animalId ? "engorda" : null}
          )
          returning *`;

        if (data.animalId) {
          // Só marca como vendido quem ainda está em "engorda" — protege
          // contra reenvio/duplo clique: uma segunda tentativa pro mesmo
          // animal não acha mais nenhuma linha pra atualizar e a transação
          // inteira (venda + financeiro) é desfeita.
          const animaisAtualizados: { id: string }[] = await tx`
            update animais set status = 'vendido',
              peso_kg = coalesce(${data.pesoAtualizado ?? null}::numeric, peso_kg)
            where id = ${data.animalId} and fazenda_id = ${data.fazendaId} and status = 'engorda'
            returning id`;
          if (animaisAtualizados.length === 0) {
            throw new Error(
              "Esse animal já foi vendido ou não está mais em engorda — venda não registrada.",
            );
          }
        }

        return vendas[0];
      });

      return { data: normalizarLinha(venda) as any, error: null };
    } catch (erro) {
      return {
        data: null,
        error: { message: erro instanceof Error ? erro.message : "Erro ao registrar venda." },
      };
    }
  });

/**
 * Marca um ou mais lançamentos "a_receber" como "recebido" de uma vez —
 * cobre o caso comum de o comprador pagar várias vendas juntas (semanal,
 * quinzenal, mensal) em vez de uma confirmação por venda.
 */
export const marcarLancamentosRecebidos = createServerFn({ method: "POST" })
  .inputValidator((dados: { token: string | null; ids: string[] }) => dados)
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await usuarioIdDaSessao(sql, data.token);
      if (!userId) return { data: null, error: { message: "Não autenticado." } };
      if (data.ids.length === 0) return { data: [], error: null };

      const atualizados: any[] = await sql`
        update financeiro_lancamentos
        set status = case when status = 'a_receber' then 'recebido' else 'confirmado' end,
            updated_at = now()
        where id = any(${data.ids}) and status in ('a_receber', 'a_pagar')
          and fazenda_id in (
            select id from fazendas where dono_id = ${userId}
            union
            select fazenda_id from fazenda_membros where user_id = ${userId})
        returning *`;
      return { data: normalizarLinhas(atualizados) as any, error: null };
    } catch (erro) {
      return {
        data: null,
        error: { message: erro instanceof Error ? erro.message : "Erro ao marcar como recebido." },
      };
    }
  });

// ---------------------------------------------------------------------------
// Venda de um animal do rebanho e estorno de vendas
// ---------------------------------------------------------------------------

/**
 * Vende um animal de qualquer situação (vaca, bezerro, ovelha, engorda...):
 * receita no Financeiro + registro da venda + animal "vendido", tudo junto.
 * Guarda a situação de antes pra um estorno devolver o animal igual.
 */
export const venderAnimal = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      animalId: string;
      valorTotal: number;
      data: string;
      comprador?: string | null;
      pago?: boolean;
      formaPagamento?: string;
      parcelas?: number | null;
      pesoKg?: number | null;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      if (!(data.valorTotal > 0)) {
        return { data: null, error: { message: "Informe o valor da venda." } };
      }

      const resultado = await sql.begin(async (tx) => {
        const linhas: {
          id: string;
          nome: string | null;
          brinco: string | null;
          categoria: string | null;
          especie: string | null;
          status: string | null;
          lote: string | null;
        }[] = await tx`
          select id, nome, brinco, categoria, especie, status, lote from animais
          where id = ${data.animalId} and fazenda_id = ${data.fazendaId}
          for update`;
        const animal = linhas[0];
        if (!animal) throw new Error("Animal não encontrado.");
        if (animal.status === "vendido" || animal.status === "morto") {
          throw new Error("Esse animal já saiu do rebanho.");
        }

        const produto = especieDoAnimal(animal) === "ovino" ? "ovino" : "boi";
        const valorTotal = Math.round(data.valorTotal * 100) / 100;
        const comprador = data.comprador?.trim() || null;
        const status = data.pago ? "recebido" : "a_receber";
        const formaPagamento = data.pago ? (data.formaPagamento ?? "dinheiro") : "dinheiro";
        const cartao = await parcelasDoCartao(
          tx as unknown as Sql,
          data.fazendaId,
          data.pago ? formaPagamento : null,
          data.parcelas,
        );
        if (cartao.erro) throw new Error(cartao.erro);
        const parcelas = cartao.parcelas;
        const nome = `${animal.nome ?? "animal"}${animal.brinco ? ` (${animal.brinco})` : ""}`;
        const descricao = `Venda de ${nome}${comprador ? ` — ${comprador}` : ""}`;

        const financeiros: { id: string }[] = await tx`
          insert into financeiro_lancamentos
            (fazenda_id, tipo, descricao, valor, data, categoria, status, forma_pagamento, parcelas, lote)
          values (${data.fazendaId}, 'receita', ${descricao}, ${valorTotal}, ${data.data},
                  ${`venda_${produto}`}, ${status}, ${formaPagamento}, ${parcelas}, ${animal.lote})
          returning id`;

        const vendas: { id: string }[] = await tx`
          insert into vendas (
            fazenda_id, produto, quantidade, unidade, preco_unitario, valor_total, comprador, data,
            financeiro_id, animal_id, animais_ids, status_anterior
          )
          values (
            ${data.fazendaId}, ${produto}, 1, 'cabeça', ${valorTotal}, ${valorTotal}, ${comprador},
            ${data.data}, ${financeiros[0]!.id}, ${animal.id}, ${[animal.id]}, ${animal.status}
          )
          returning id`;

        const peso = Number(data.pesoKg ?? 0);
        if (peso > 0) {
          await tx`
            insert into manejos (fazenda_id, animal_id, tipo, data, valor, descricao, criado_por)
            values (${data.fazendaId}, ${animal.id}, 'pesagem', ${data.data}, ${peso}, 'Peso na venda', ${userId})`;
        }
        await tx`
          update animais set status = 'vendido',
            peso_kg = case when ${peso} > 0 then ${peso} else peso_kg end
          where id = ${animal.id}`;

        return { vendaId: vendas[0]!.id };
      });

      return { data: resultado, error: null };
    } catch (erro) {
      return {
        data: null,
        error: { message: erro instanceof Error ? erro.message : "Erro ao registrar a venda." },
      };
    }
  });

/**
 * Desfaz uma venda (leite, derivado, animal ou lote): apaga a venda e a
 * receita dela no Financeiro e devolve os animais à situação de antes.
 */
export const estornarVenda = createServerFn({ method: "POST" })
  .inputValidator((dados: { token: string | null; fazendaId: string; vendaId: string }) => dados)
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }

      const resultado = await sql.begin(async (tx) => {
        const linhas: {
          id: string;
          produto: string;
          lote: string | null;
          animal_id: string | null;
          animais_ids: string[] | null;
          status_anterior: string | null;
          financeiro_id: string | null;
        }[] = await tx`
          select id, produto, lote, animal_id, animais_ids, status_anterior, financeiro_id
          from vendas where id = ${data.vendaId} and fazenda_id = ${data.fazendaId}
          for update`;
        const venda = linhas[0];
        if (!venda) throw new Error("Venda não encontrada.");

        let ids = venda.animais_ids ?? (venda.animal_id ? [venda.animal_id] : []);
        if (ids.length === 0 && venda.lote) {
          // Venda de lote feita antes de guardarmos a lista de animais: volta
          // quem do lote está vendido e não tem venda própria.
          const doLote: { id: string }[] = await tx`
            select a.id from animais a
            where a.fazenda_id = ${data.fazendaId} and a.lote = ${venda.lote}
              and a.status = 'vendido'
              and not exists (
                select 1 from vendas v where v.animal_id = a.id and v.id <> ${venda.id}
              )`;
          ids = doLote.map((a) => a.id);
        }
        const voltaPara =
          venda.status_anterior ?? (["boi", "ovino"].includes(venda.produto) ? "engorda" : "ativo");
        let animaisDevolvidos = 0;
        if (ids.length > 0) {
          const devolvidos: { id: string }[] = await tx`
            update animais set status = ${voltaPara}, updated_at = now()
            where id = any(${ids}) and fazenda_id = ${data.fazendaId} and status = 'vendido'
            returning id`;
          animaisDevolvidos = devolvidos.length;
        }

        await tx`delete from vendas where id = ${venda.id}`;
        if (venda.financeiro_id) {
          await tx`delete from financeiro_lancamentos where id = ${venda.financeiro_id}`;
        }
        return { animaisDevolvidos };
      });

      return { data: resultado, error: null };
    } catch (erro) {
      return {
        data: null,
        error: { message: erro instanceof Error ? erro.message : "Erro ao estornar a venda." },
      };
    }
  });

// ---------------------------------------------------------------------------
// Engorda por lote: pesagem em massa e venda do lote inteiro
// ---------------------------------------------------------------------------

/**
 * Registra a pesagem de vários animais de um lote de uma vez — um manejo
 * "pesagem" por animal + atualização do peso_kg, tudo na mesma transação.
 * Se um dos animais não pertencer à fazenda, a operação inteira é desfeita
 * (evita atualizar 5 animais e falhar silenciosamente no 6º).
 */
export const registrarPesagemLote = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      data: string;
      pesagens: { animalId: string; peso: number }[];
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      const validas = data.pesagens.filter((p) => p.peso > 0);
      if (validas.length === 0) {
        return { data: null, error: { message: "Informe ao menos um peso maior que zero." } };
      }

      const total = await sql.begin(async (tx) => {
        let registrados = 0;
        for (const p of validas) {
          const encontrados: { id: string }[] = await tx`
            select id from animais
            where id = ${p.animalId} and fazenda_id = ${data.fazendaId}`;
          if (encontrados.length === 0) {
            throw new Error("Um dos animais do lote não foi encontrado — pesagem não registrada.");
          }
          // Pesagem lançada com data antiga não pode sobrescrever o peso
          // atual de quem já tem uma pesagem mais nova.
          await tx`
            update animais set peso_kg = ${p.peso}
            where id = ${p.animalId} and fazenda_id = ${data.fazendaId}
              and not exists (
                select 1 from manejos m
                where m.animal_id = ${p.animalId} and m.tipo = 'pesagem' and m.data > ${data.data}
              )`;
          await tx`
            insert into manejos (fazenda_id, animal_id, tipo, data, valor, criado_por)
            values (${data.fazendaId}, ${p.animalId}, 'pesagem', ${data.data}, ${p.peso}, ${userId})`;
          registrados++;
        }
        return registrados;
      });

      return { data: { registrados: total } as any, error: null };
    } catch (erro) {
      return {
        data: null,
        error: {
          message: erro instanceof Error ? erro.message : "Erro ao registrar pesagem do lote.",
        },
      };
    }
  });

/**
 * Vende todos os animais de um lote (que ainda estejam em "engorda") numa
 * venda só: um lançamento financeiro, uma linha em vendas (com o peso e
 * valor somados do lote) e todos os animais marcados como vendidos — tudo
 * na mesma transação, ou nada persiste.
 */
export const registrarVendaLote = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      lote: string;
      precoUnitario: number;
      comprador?: string | null;
      data: string;
      pago?: boolean;
      formaPagamento?: string;
      parcelas?: number | null;
      // "boi"/"arroba" (padrão, mantém o comportamento de sempre) ou
      // "ovino"/"kg" pra fazenda que não usa arroba.
      produto?: string;
      unidade?: string;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      if (data.precoUnitario <= 0) {
        return { data: null, error: { message: "Informe um preço maior que zero." } };
      }

      const produto = data.produto ?? "boi";
      const unidade = data.unidade ?? "arroba";
      const kgPorUnidade = unidade === "kg" ? 1 : 15;

      const resultado = await sql.begin(async (tx) => {
        // Trava as linhas do lote pra evitar duas vendas simultâneas do
        // mesmo lote (duplo clique, reenvio) contarem os mesmos animais.
        const animaisLote: { id: string; peso_kg: string | null }[] = await tx`
          select id, peso_kg from animais
          where fazenda_id = ${data.fazendaId} and lote = ${data.lote} and status = 'engorda'
          for update`;
        if (animaisLote.length === 0) {
          throw new Error("Não há animais em engorda nesse lote — venda não registrada.");
        }
        const pesoTotal = animaisLote.reduce((s, a) => s + Number(a.peso_kg ?? 0), 0);
        if (pesoTotal <= 0) {
          throw new Error(
            "Os animais do lote não têm peso registrado — registre uma pesagem antes de vender.",
          );
        }
        const arrobas = pesoTotal / kgPorUnidade;
        const valorTotal = Math.round(arrobas * data.precoUnitario * 100) / 100;
        const status = data.pago ? "recebido" : "a_receber";
        const formaPagamento = data.pago ? (data.formaPagamento ?? "dinheiro") : "dinheiro";
        const cartao = await parcelasDoCartao(
          tx as unknown as Sql,
          data.fazendaId,
          data.pago ? formaPagamento : null,
          data.parcelas,
        );
        if (cartao.erro) throw new Error(cartao.erro);
        const nomeLote = /^lote\b/i.test(data.lote.trim()) ? data.lote.trim() : `lote ${data.lote}`;
        const descricao = `Venda do ${nomeLote}${data.comprador ? ` — ${data.comprador}` : ""} (${animaisLote.length} cab)`;

        const financeiros: { id: string }[] = await tx`
          insert into financeiro_lancamentos (fazenda_id, tipo, descricao, valor, data, categoria, status, forma_pagamento, parcelas, lote)
          values (${data.fazendaId}, 'receita', ${descricao}, ${valorTotal}, ${data.data}, ${`venda_${produto}`}, ${status}, ${formaPagamento}, ${cartao.parcelas}, ${data.lote})
          returning id`;
        const financeiroId = financeiros[0]!.id;

        const vendas: any[] = await tx`
          insert into vendas (
            fazenda_id, produto, quantidade, unidade, preco_unitario, valor_total, comprador, data, financeiro_id, lote
          )
          values (
            ${data.fazendaId}, ${produto}, ${arrobas}, ${unidade}, ${data.precoUnitario},
            ${valorTotal}, ${data.comprador ?? null}, ${data.data}, ${financeiroId}, ${data.lote}
          )
          returning *`;

        const idsLote = animaisLote.map((a) => a.id);
        const vendidos: { id: string }[] = await tx`
          update animais set status = 'vendido'
          where id = any(${idsLote}) and fazenda_id = ${data.fazendaId} and status = 'engorda'
          returning id`;
        await tx`
          update vendas set animais_ids = ${vendidos.map((v) => v.id)}, status_anterior = 'engorda'
          where id = ${vendas[0].id}`;

        return { venda: vendas[0], qtdAnimais: vendidos.length, pesoTotal, arrobas, valorTotal };
      });

      return {
        data: { ...resultado, venda: normalizarLinha(resultado.venda) } as any,
        error: null,
      };
    } catch (erro) {
      return {
        data: null,
        error: {
          message: erro instanceof Error ? erro.message : "Erro ao registrar venda do lote.",
        },
      };
    }
  });

// ---------------------------------------------------------------------------
// Financeiro > Contas: conta (obrigação) + parcelas (vencimentos dela)
// ---------------------------------------------------------------------------

/**
 * Cria uma conta a receber/a pagar e já gera suas parcelas na mesma
 * transação. Pra conta "à vista" o chamador manda parcelamento = null, o
 * que gera 1 parcela só vencendo na data de emissão.
 */
export const criarConta = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      tipo: "a_receber" | "a_pagar";
      descricao: string;
      valorTotal: number;
      dataEmissao: string;
      categoria?: string | null;
      pessoa?: string | null;
      animalId?: string | null;
      formaPagamento?: string | null;
      observacoes?: string | null;
      parcelamento: {
        numParcelas: number;
        primeiroVencimento: string;
        intervaloDias: number;
      } | null;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      const bloqueio = await bloqueioDePlano(sql, data.fazendaId, "financeiroCompleto");
      if (bloqueio) return { data: null, error: { message: bloqueio } };
      if (!data.descricao.trim()) {
        return { data: null, error: { message: "Informe uma descrição para a conta." } };
      }
      if (!Number.isFinite(data.valorTotal) || data.valorTotal <= 0) {
        return { data: null, error: { message: "O valor total precisa ser maior que zero." } };
      }
      if (data.tipo !== "a_receber" && data.tipo !== "a_pagar") {
        return { data: null, error: { message: "Tipo de conta inválido." } };
      }
      if (!data.dataEmissao) {
        return { data: null, error: { message: "Informe a data da conta." } };
      }

      const numParcelas = data.parcelamento
        ? Math.max(1, Math.floor(data.parcelamento.numParcelas))
        : 1;
      if (data.parcelamento && (!Number.isFinite(numParcelas) || numParcelas < 1)) {
        return { data: null, error: { message: "Informe ao menos 1 parcela." } };
      }
      const primeiroVencimento = data.parcelamento?.primeiroVencimento ?? data.dataEmissao;
      if (!primeiroVencimento) {
        return { data: null, error: { message: "Informe a data do primeiro vencimento." } };
      }
      const intervaloDias = data.parcelamento
        ? Math.max(1, Math.floor(data.parcelamento.intervaloDias))
        : 0;

      const { gerarParcelas } = await import("./parcelamento");
      const geradas = gerarParcelas(
        data.valorTotal,
        numParcelas,
        primeiroVencimento,
        intervaloDias,
      );

      const resultado = await sql.begin(async (tx) => {
        const contas: any[] = await tx`
          insert into contas (
            fazenda_id, tipo, descricao, valor_total, valor_restante, categoria,
            pessoa, animal_id, forma_pagamento, data_emissao, observacoes
          )
          values (
            ${data.fazendaId}, ${data.tipo}, ${data.descricao.trim()}, ${data.valorTotal},
            ${data.valorTotal}, ${data.categoria ?? null}, ${data.pessoa ?? null},
            ${data.animalId ?? null}, ${data.formaPagamento ?? null}, ${data.dataEmissao},
            ${data.observacoes ?? null}
          )
          returning *`;
        const conta = contas[0]!;

        const entradasParcelas = geradas.map((p) => ({
          conta_id: conta.id,
          fazenda_id: data.fazendaId,
          numero: p.numero,
          total_parcelas: p.totalParcelas,
          valor: p.valor,
          vencimento: p.vencimento,
        }));
        const parcelasInseridas: any[] =
          await tx`insert into parcelas ${tx(entradasParcelas as any)} returning *`;

        return { conta, parcelas: parcelasInseridas };
      });

      return {
        data: {
          conta: normalizarLinha(resultado.conta),
          parcelas: normalizarLinhas(resultado.parcelas),
        } as any,
        error: null,
      };
    } catch (erro) {
      return {
        data: null,
        error: { message: erro instanceof Error ? erro.message : "Erro ao criar conta." },
      };
    }
  });

/**
 * Marca uma parcela como paga e recalcula o valor_restante/status da conta
 * pai na mesma transação — "pendente" enquanto nada foi pago, "parcial"
 * enquanto falta algo, "pago" quando valor_restante chega a zero.
 */
export const marcarParcelaPaga = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      parcelaId: string;
      pagoEm?: string | null;
      formaPagamento?: string | null;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      const bloqueio = await bloqueioDePlano(sql, data.fazendaId, "financeiroCompleto");
      if (bloqueio) return { data: null, error: { message: bloqueio } };

      const resultado = await sql.begin(async (tx) => {
        const parcelas: any[] = await tx`
          select * from parcelas where id = ${data.parcelaId} and fazenda_id = ${data.fazendaId}
          for update`;
        const parcela = parcelas[0];
        if (!parcela) throw new Error("Parcela não encontrada.");
        if (parcela.status === "pago") throw new Error("Esta parcela já está marcada como paga.");
        if (parcela.status === "cancelado") throw new Error("Esta parcela está cancelada.");

        await tx`
          update parcelas set
            status = 'pago',
            pago_em = coalesce(${data.pagoEm ?? null}::date, current_date),
            forma_pagamento = ${data.formaPagamento ?? null},
            updated_at = now()
          where id = ${data.parcelaId}`;

        const pendentes: { valor: string }[] = await tx`
          select valor from parcelas where conta_id = ${parcela.conta_id} and status = 'pendente'`;
        const valorRestante = pendentes.reduce((soma, p) => soma + Number(p.valor), 0);
        const novoStatus = valorRestante <= 0 ? "pago" : "parcial";
        await tx`
          update contas set valor_restante = ${valorRestante}, status = ${novoStatus}, updated_at = now()
          where id = ${parcela.conta_id}`;

        const atualizadas: any[] = await tx`select * from parcelas where id = ${data.parcelaId}`;
        return atualizadas[0];
      });

      return { data: normalizarLinha(resultado) as any, error: null };
    } catch (erro) {
      return {
        data: null,
        error: {
          message: erro instanceof Error ? erro.message : "Erro ao marcar parcela como paga.",
        },
      };
    }
  });

/**
 * Cancela uma conta inteira: a conta vira "cancelado" e toda parcela ainda
 * pendente também — parcelas já pagas continuam como estavam (histórico).
 */
export const cancelarConta = createServerFn({ method: "POST" })
  .inputValidator((dados: { token: string | null; fazendaId: string; contaId: string }) => dados)
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      const bloqueio = await bloqueioDePlano(sql, data.fazendaId, "financeiroCompleto");
      if (bloqueio) return { data: null, error: { message: bloqueio } };

      const resultado = await sql.begin(async (tx) => {
        const contas: any[] = await tx`
          update contas set status = 'cancelado', updated_at = now()
          where id = ${data.contaId} and fazenda_id = ${data.fazendaId}
          returning *`;
        if (contas.length === 0) throw new Error("Conta não encontrada.");
        await tx`
          update parcelas set status = 'cancelado', updated_at = now()
          where conta_id = ${data.contaId} and status = 'pendente'`;
        return contas[0];
      });

      return { data: normalizarLinha(resultado) as any, error: null };
    } catch (erro) {
      return {
        data: null,
        error: { message: erro instanceof Error ? erro.message : "Erro ao cancelar conta." },
      };
    }
  });

// ---------------------------------------------------------------------------
// Edição do Financeiro: lançamento (com a venda de origem), conta e parcela
// ---------------------------------------------------------------------------

type Linha = {
  id: string;
  tipo: string;
  status: string;
  quantidade: string | number;
  forma_pagamento: string | null;
  producao_id: string | null;
  reproducao_id: string | null;
  valor_total: string | number;
  conta_id: string;
  numero: number;
  valor: string | number;
};

const FORMAS_VALIDAS = ["dinheiro", "pix", "cartao", "boleto", "transferencia", "cheque", "outro"];

function formaValida(forma: string | null | undefined, padrao: string | null) {
  if (!forma) return padrao;
  return FORMAS_VALIDAS.includes(forma) ? forma : padrao;
}

/**
 * Edita um lançamento de qualquer origem. Se nasceu de uma venda, a venda
 * acompanha (valor, preço unitário, data, comprador); se nasceu da
 * alimentação do lote, o custo e a data do registro também mudam lá.
 * Custos de derivado, reprodução e manejo são editados direto.
 */
export const editarLancamento = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      id: string;
      descricao: string;
      valor: number;
      data: string;
      categoria?: string | null;
      formaPagamento?: string | null;
      parcelas?: number | null;
      status?: "recebido" | "a_receber" | "confirmado" | "a_pagar" | null;
      comprador?: string | null | undefined;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      const descricao = data.descricao.trim();
      const valor = Math.round(Number(data.valor) * 100) / 100;
      if (!descricao) throw new Error("Informe a descrição.");
      if (!Number.isFinite(valor) || valor <= 0)
        throw new Error("Informe um valor maior que zero.");
      if (!data.data) throw new Error("Informe a data.");

      const resultado = await sql.begin(async (tx) => {
        const linhas: Linha[] = await tx`
          select * from financeiro_lancamentos
          where id = ${data.id} and fazenda_id = ${data.fazendaId} for update`;
        const lanc = linhas[0];
        if (!lanc) throw new Error("Lançamento não encontrado.");
        const forma = formaValida(data.formaPagamento, lanc.forma_pagamento ?? "dinheiro");
        const cartao = await parcelasDoCartao(
          tx as unknown as Sql,
          data.fazendaId,
          forma,
          data.parcelas,
        );
        if (cartao.erro) throw new Error(cartao.erro);
        const parcelas = cartao.parcelas;
        // Só receita alterna entre "a receber" e "recebido"; despesa fica como está.
        // Receita alterna recebido/a receber. Despesa "a pagar" (dias futuros
        // da rotina de alimentação) só pode ser quitada aqui; despesa comum
        // não vira "a pagar" pela edição (isso é conta, plano Caderno).
        const status =
          lanc.tipo === "receita" && (data.status === "recebido" || data.status === "a_receber")
            ? data.status
            : lanc.tipo === "despesa" && lanc.status === "a_pagar" && data.status === "confirmado"
              ? "confirmado"
              : lanc.status;

        await tx`
          update financeiro_lancamentos set
            descricao = ${descricao}, valor = ${valor}, data = ${data.data},
            categoria = ${data.categoria || null}, forma_pagamento = ${forma},
            parcelas = ${parcelas}, status = ${status}, updated_at = now()
          where id = ${data.id}`;

        // Custo da alimentação do lote: o registro de origem (Confinamento)
        // acompanha, para o custo do dia e a data nunca divergirem.
        await tx`
          update alimentacao_lote set custo_dia = ${valor}, data = ${data.data}, updated_at = now()
          where despesa_id = ${data.id}`;

        const vendas: Linha[] = await tx`
          select id, quantidade from vendas where financeiro_id = ${data.id} for update`;
        const venda = vendas[0];
        if (venda) {
          const qtd = Number(venda.quantidade) || 1;
          await tx`
            update vendas set
              valor_total = ${valor},
              preco_unitario = ${Math.round((valor / qtd) * 100) / 100},
              data = ${data.data},
              updated_at = now()
            where id = ${venda.id}`;
          if (data.comprador !== undefined) {
            await tx`
              update vendas set comprador = ${data.comprador?.trim() || null}
              where id = ${venda.id}`;
          }
        }
        return { vendaAtualizada: !!venda };
      });
      return { data: resultado, error: null };
    } catch (erro) {
      return {
        data: null,
        error: { message: erro instanceof Error ? erro.message : "Erro ao editar o lançamento." },
      };
    }
  });

// Recalcula total, saldo e situação da conta a partir das parcelas.
async function recalcularConta(tx: TransactionSql, contaId: string) {
  const ps: { valor: string; status: string }[] = await tx`
    select valor, status from parcelas where conta_id = ${contaId}`;
  const ativas = ps.filter((p) => p.status !== "cancelado");
  const total = ativas.reduce((s, p) => s + Number(p.valor), 0);
  const restante = ativas
    .filter((p) => p.status === "pendente")
    .reduce((s, p) => s + Number(p.valor), 0);
  const algumPago = ativas.some((p) => p.status === "pago");
  const status = restante <= 0 && algumPago ? "pago" : algumPago ? "parcial" : "pendente";
  await tx`
    update contas set valor_total = ${Math.round(total * 100) / 100},
      valor_restante = ${Math.round(restante * 100) / 100}, status = ${status}, updated_at = now()
    where id = ${contaId}`;
}

/**
 * Edita os dados de uma conta. Mudar o valor total redistribui a diferença
 * entre as parcelas ainda pendentes (as já pagas não mudam).
 */
export const editarConta = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      contaId: string;
      descricao: string;
      valorTotal: number;
      dataEmissao: string;
      categoria?: string | null;
      pessoa?: string | null;
      formaPagamento?: string | null;
      observacoes?: string | null;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      const bloqueio = await bloqueioDePlano(sql, data.fazendaId, "financeiroCompleto");
      if (bloqueio) return { data: null, error: { message: bloqueio } };
      const descricao = data.descricao.trim();
      const novoTotal = Math.round(Number(data.valorTotal) * 100) / 100;
      if (!descricao) throw new Error("Informe a descrição.");
      if (!Number.isFinite(novoTotal) || novoTotal <= 0) {
        throw new Error("Informe um valor maior que zero.");
      }
      if (!data.dataEmissao) throw new Error("Informe a data da conta.");

      await sql.begin(async (tx) => {
        const cs: Linha[] = await tx`
          select * from contas where id = ${data.contaId} and fazenda_id = ${data.fazendaId}
          for update`;
        const conta = cs[0];
        if (!conta) throw new Error("Conta não encontrada.");
        if (conta.status === "cancelado") throw new Error("Conta cancelada não pode ser editada.");

        await tx`
          update contas set descricao = ${descricao}, data_emissao = ${data.dataEmissao},
            categoria = ${data.categoria || null}, pessoa = ${data.pessoa?.trim() || null},
            forma_pagamento = ${formaValida(data.formaPagamento, conta.forma_pagamento)},
            observacoes = ${data.observacoes?.trim() || null}, updated_at = now()
          where id = ${data.contaId}`;

        if (Math.abs(novoTotal - Number(conta.valor_total)) >= 0.005) {
          const ps: Linha[] = await tx`
            select * from parcelas where conta_id = ${data.contaId} and status <> 'cancelado'
            order by numero for update`;
          const pagas = ps.filter((p) => p.status === "pago");
          const pendentes = ps.filter((p) => p.status === "pendente");
          const somaPagas = pagas.reduce((s, p) => s + Number(p.valor), 0);
          const restante = Math.round((novoTotal - somaPagas) * 100) / 100;
          if (pendentes.length === 0) {
            throw new Error(
              "Todas as parcelas já foram pagas. Reabra uma parcela para mudar o valor.",
            );
          }
          if (restante <= 0) {
            throw new Error(
              `O valor precisa ser maior que o já pago (${somaPagas.toFixed(2).replace(".", ",")}).`,
            );
          }
          const { gerarParcelas } = await import("./parcelamento");
          const novas = gerarParcelas(restante, pendentes.length, "2000-01-01", 1);
          for (let i = 0; i < pendentes.length; i++) {
            await tx`
              update parcelas set valor = ${novas[i]!.valor}, updated_at = now()
              where id = ${pendentes[i]!.id}`;
          }
        }
        await recalcularConta(tx, data.contaId);
      });
      return { data: { ok: true }, error: null };
    } catch (erro) {
      return {
        data: null,
        error: { message: erro instanceof Error ? erro.message : "Erro ao editar a conta." },
      };
    }
  });

/**
 * Edita uma parcela: vencimento e valor (pendente), data e forma do
 * pagamento (paga), ou reabre uma parcela paga por engano.
 */
export const editarParcela = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      parcelaId: string;
      vencimento?: string | null;
      valor?: number | null;
      pagoEm?: string | null;
      formaPagamento?: string | null;
      reabrir?: boolean;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      const bloqueio = await bloqueioDePlano(sql, data.fazendaId, "financeiroCompleto");
      if (bloqueio) return { data: null, error: { message: bloqueio } };
      await sql.begin(async (tx) => {
        const ps: Linha[] = await tx`
          select * from parcelas where id = ${data.parcelaId} and fazenda_id = ${data.fazendaId}
          for update`;
        const p = ps[0];
        if (!p) throw new Error("Parcela não encontrada.");
        if (p.status === "cancelado") throw new Error("Parcela cancelada não pode ser editada.");

        if (data.reabrir) {
          if (p.status !== "pago") throw new Error("Só dá para reabrir uma parcela paga.");
          await tx`
            update parcelas set status = 'pendente', pago_em = null, updated_at = now()
            where id = ${p.id}`;
        } else if (p.status === "pago") {
          await tx`
            update parcelas set pago_em = coalesce(${data.pagoEm ?? null}::date, pago_em),
              forma_pagamento = ${formaValida(data.formaPagamento, p.forma_pagamento)},
              updated_at = now()
            where id = ${p.id}`;
        } else {
          const valor =
            data.valor == null ? Number(p.valor) : Math.round(Number(data.valor) * 100) / 100;
          if (!Number.isFinite(valor) || valor <= 0) {
            throw new Error("Informe um valor maior que zero.");
          }
          await tx`
            update parcelas set valor = ${valor},
              vencimento = coalesce(${data.vencimento ?? null}::date, vencimento),
              forma_pagamento = ${formaValida(data.formaPagamento, p.forma_pagamento)},
              updated_at = now()
            where id = ${p.id}`;
        }
        await recalcularConta(tx, p.conta_id);
      });
      return { data: { ok: true }, error: null };
    } catch (erro) {
      return {
        data: null,
        error: { message: erro instanceof Error ? erro.message : "Erro ao editar a parcela." },
      };
    }
  });

// ---------------------------------------------------------------------------
// Estágio do animal pela idade (bezerro → novilha → vaca ...), ver lib/estagios
// ---------------------------------------------------------------------------

export const atualizarEstagios = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      fazendaId: string;
      /** Só estes animais (ex.: o que acabou de ser editado). */
      animalIds?: string[] | null;
      /** Recalcula do zero (pode voltar) — usado quando a data de nascimento mudou. */
      recalcular?: boolean;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const userId = await fazendaDoUsuario(sql, data.token, data.fazendaId);
      if (!userId) {
        return { data: null, error: { message: "Não autenticado ou fazenda inválida." } };
      }
      const { proximoEstagio } = await import("./estagios");
      const { especieDoAnimal } = await import("./especies");
      const { hojeISO } = await import("./formato");

      const animais: {
        id: string;
        nome: string | null;
        categoria: string | null;
        especie: string | null;
        sexo: string | null;
        nascimento: Date | string | null;
        ja_pariu: boolean;
      }[] = await sql`
        select a.id, a.nome, a.categoria, a.especie, a.sexo, a.nascimento,
          exists (
            select 1 from reproducao r where r.animal_id = a.id and r.tipo = 'parto'
          ) as ja_pariu
        from animais a
        where a.fazenda_id = ${data.fazendaId}
          and a.nascimento is not null
          and coalesce(a.status, 'ativo') not in ('vendido', 'morto')
          ${data.animalIds?.length ? sql`and a.id = any(${data.animalIds})` : sql``}`;

      const hoje = hojeISO();
      const alterados: { id: string; nome: string | null; de: string; para: string }[] = [];
      for (const a of animais) {
        const nascimento =
          a.nascimento instanceof Date ? a.nascimento.toISOString().slice(0, 10) : a.nascimento;
        const para = proximoEstagio(
          {
            especie: especieDoAnimal(a),
            sexo: a.sexo,
            categoria: a.categoria,
            nascimento,
            jaPariu: a.ja_pariu,
          },
          hoje,
          { permitirVoltar: !!data.recalcular },
        );
        if (para && a.categoria) alterados.push({ id: a.id, nome: a.nome, de: a.categoria, para });
      }
      if (alterados.length > 0) {
        await sql.begin(async (tx) => {
          for (const m of alterados) {
            await tx`
              update animais set categoria = ${m.para}, updated_at = now()
              where id = ${m.id} and fazenda_id = ${data.fazendaId}`;
          }
        });
      }
      return { data: { alterados }, error: null };
    } catch (erro) {
      return {
        data: null,
        error: {
          message: erro instanceof Error ? erro.message : "Erro ao atualizar os estágios.",
        },
      };
    }
  });
