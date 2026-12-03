/**
 * Painel do administrador: números da base e dos assinantes, só leitura.
 * Administrador = e-mail listado em ADMIN_EMAILS (o servidor confere em toda
 * chamada). Não devolve senha, token nem dados de cartão.
 */
import { createServerFn } from "@tanstack/react-start";
import type { Sql } from "./pg.server";
import { getPlano } from "./planos";

type Resp<T> = { data: T; error: null } | { data: null; error: { message: string } };
const erro = (message: string) => ({ data: null, error: { message } }) as const;

export type PainelAssinante = {
  fazenda: string;
  local: string | null;
  dono: string | null;
  email: string | null;
  plano: string;
  periodo: string;
  valor: number;
  status: string;
  /** Cartão (Mercado Pago), Pix ou boleto (Asaas). */
  meio: string;
  desde: string | null;
  /** Ativa: próxima cobrança estimada. Cancelada: fim do acesso pago. */
  vence_em: string | null;
};

export type PainelProximoLimite = {
  fazenda: string;
  dono: string | null;
  email: string | null;
  plano: string;
  usados: number;
  limite: number;
};

export type PainelAdmin = {
  gerado_em: string;
  contas: {
    total: number;
    novas_7d: number;
    novas_30d: number;
    acesso_total: number;
    nos_planos: number;
    por_plano: { plano: string; quantidade: number }[];
  };
  uso: {
    registros_desde: string | null;
    ativas_7d: number;
    ativas_30d: number;
    sem_acesso_registrado: number;
  };
  base: { fazendas: number; animais: number };
  assinaturas: { ativas: number; pausadas: number; canceladas_com_acesso: number };
  assinantes: PainelAssinante[];
  vencimentos_7d: number;
  vencimentos_30d: number;
  perto_do_limite: PainelProximoLimite[];
};

async function banco(): Promise<Sql> {
  const { conexao } = await import("./pg.server");
  return conexao();
}

function ehAdmin(email: string): boolean {
  const lista = (process.env["ADMIN_EMAILS"] ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return lista.includes(email.toLowerCase());
}

function somarMeses(d: Date, meses: number): Date {
  const r = new Date(d);
  r.setUTCMonth(r.getUTCMonth() + meses);
  return r;
}

/** Próxima cobrança estimada: início da assinatura mais períodos até passar de agora. */
export function proximaCobranca(inicio: Date, periodo: string, agora = new Date()): Date {
  const meses = periodo === "anual" ? 12 : 1;
  let fim = somarMeses(inicio, meses);
  for (let i = 0; fim <= agora && i < 600; i++) fim = somarMeses(fim, meses);
  return fim;
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export const painelAdmin = createServerFn({ method: "POST" })
  .inputValidator((d: { token: string | null }) => d)
  .handler(async ({ data }): Promise<Resp<PainelAdmin>> => {
    try {
      if (!data.token) return erro("Não autenticado.");
      const sql = await banco();
      const u: { email: string }[] = await sql`
        select u.email from sessoes s join usuarios u on u.id = s.user_id
        where s.token = ${data.token} limit 1`;
      if (!u[0]) return erro("Não autenticado.");
      if (!ehAdmin(u[0].email)) return erro("Sem permissão.");

      const [c]: { total: number; novas_7d: number; novas_30d: number }[] = await sql`
        select count(*)::int as total,
          count(*) filter (where created_at > now() - interval '7 days')::int as novas_7d,
          count(*) filter (where created_at > now() - interval '30 days')::int as novas_30d
        from usuarios`;
      const porPlano: { plano: string; acesso_total: boolean; quantidade: number }[] = await sql`
        select coalesce(plano, 'gratis') as plano, coalesce(acesso_total, false) as acesso_total,
               count(*)::int as quantidade
        from fazendas group by 1, 2 order by 3 desc`;
      const acessoTotal = porPlano
        .filter((p) => p.acesso_total)
        .reduce((s, p) => s + p.quantidade, 0);
      const nosPlanos = porPlano
        .filter((p) => !p.acesso_total)
        .reduce((s, p) => s + p.quantidade, 0);
      const grupos = new Map<string, number>();
      for (const p of porPlano) {
        const nome = p.acesso_total ? "Acesso total (contas antigas)" : getPlano(p.plano).nome;
        grupos.set(nome, (grupos.get(nome) ?? 0) + p.quantidade);
      }

      const [uso]: {
        desde: Date | null;
        ativas_7d: number;
        ativas_30d: number;
      }[] = await sql`
        select min(created_at) as desde,
          count(distinct user_id) filter (
            where evento in ('login','uso') and created_at > now() - interval '7 days')::int as ativas_7d,
          count(distinct user_id) filter (
            where evento in ('login','uso') and created_at > now() - interval '30 days')::int as ativas_30d
        from registros_acesso`;
      const [semAcesso]: { n: number }[] = await sql`
        select count(*)::int as n from usuarios us
        where not exists (
          select 1 from registros_acesso r
          where r.user_id = us.id and r.evento in ('login','uso'))`;
      const [base]: { fazendas: number; animais: number }[] = await sql`
        select (select count(*)::int from fazendas) as fazendas,
               (select count(*)::int from animais) as animais`;

      const ass: {
        fazenda: string;
        cidade: string | null;
        estado: string | null;
        dono: string | null;
        email: string | null;
        plano: string;
        periodo: string;
        valor: string | number;
        status: string;
        ativada_em: Date | null;
        created_at: Date;
        acesso_ate: Date | null;
        provedor: string;
        forma_pagamento: string | null;
        pago_ate: Date | null;
        vencimento: string | null;
      }[] = await sql`
        select distinct on (a.fazenda_id) f.nome as fazenda, f.cidade, f.estado,
               u.nome as dono, u.email, a.plano, a.periodo, a.valor, a.status,
               a.ativada_em, a.created_at, a.acesso_ate,
               a.provedor, a.forma_pagamento, a.pago_ate,
               to_char(a.vencimento, 'YYYY-MM-DD') as vencimento
        from assinaturas a
        join fazendas f on f.id = a.fazenda_id
        left join usuarios u on u.id = f.dono_id
        where a.status in ('ativa','pausada','cancelada')
        order by a.fazenda_id, a.created_at desc`;

      const agora = new Date();
      const assinantes: PainelAssinante[] = [];
      let ativas = 0;
      let pausadas = 0;
      let canceladasComAcesso = 0;
      let v7 = 0;
      let v30 = 0;
      for (const a of ass) {
        let vence: Date | null = null;
        if (a.status === "ativa") {
          ativas++;
          vence =
            a.provedor === "asaas" && a.pago_ate
              ? new Date(a.pago_ate)
              : proximaCobranca(new Date(a.ativada_em ?? a.created_at), a.periodo, agora);
        } else if (a.status === "pausada") {
          pausadas++;
        } else if (a.acesso_ate && new Date(a.acesso_ate) > agora) {
          canceladasComAcesso++;
          vence = new Date(a.acesso_ate);
        } else {
          continue; // cancelada e já encerrada
        }
        if (vence) {
          const dias = (vence.getTime() - agora.getTime()) / 86_400_000;
          if (dias <= 7) v7++;
          if (dias <= 30) v30++;
        }
        assinantes.push({
          fazenda: a.fazenda,
          local: [a.cidade, a.estado].filter(Boolean).join("/") || null,
          dono: a.dono,
          email: a.email,
          plano: getPlano(a.plano).nome,
          periodo: a.periodo,
          valor: Number(a.valor),
          status: a.status,
          meio:
            a.provedor === "asaas" ? (a.forma_pagamento === "boleto" ? "Boleto" : "Pix") : "Cartão",
          desde: iso(a.ativada_em ?? a.created_at),
          vence_em: iso(vence),
        });
      }
      assinantes.sort((x, y) => (x.vence_em ?? "9").localeCompare(y.vence_em ?? "9"));

      const cheias: {
        fazenda: string;
        dono: string | null;
        email: string | null;
        plano: string;
        usados: number;
      }[] = await sql`
        select f.nome as fazenda, u.nome as dono, u.email, f.plano,
               (select count(*)::int from animais an
                where an.fazenda_id = f.id and coalesce(an.status, 'ativo') not in ('vendido','morto')) as usados
        from fazendas f left join usuarios u on u.id = f.dono_id
        where coalesce(f.acesso_total, false) = false`;
      const perto: PainelProximoLimite[] = [];
      for (const f of cheias) {
        const limite = getPlano(f.plano).limiteAnimais;
        if (Number.isFinite(limite) && f.usados >= Math.ceil(limite * 0.8)) {
          perto.push({
            fazenda: f.fazenda,
            dono: f.dono,
            email: f.email,
            plano: getPlano(f.plano).nome,
            usados: f.usados,
            limite,
          });
        }
      }
      perto.sort((a, b) => b.usados / b.limite - a.usados / a.limite);

      return {
        data: {
          gerado_em: agora.toISOString(),
          contas: {
            total: c!.total,
            novas_7d: c!.novas_7d,
            novas_30d: c!.novas_30d,
            acesso_total: acessoTotal,
            nos_planos: nosPlanos,
            por_plano: [...grupos].map(([plano, quantidade]) => ({ plano, quantidade })),
          },
          uso: {
            registros_desde: iso(uso!.desde),
            ativas_7d: uso!.ativas_7d,
            ativas_30d: uso!.ativas_30d,
            sem_acesso_registrado: semAcesso!.n,
          },
          base: { fazendas: base!.fazendas, animais: base!.animais },
          assinaturas: { ativas, pausadas, canceladas_com_acesso: canceladasComAcesso },
          assinantes: assinantes.slice(0, 200),
          vencimentos_7d: v7,
          vencimentos_30d: v30,
          perto_do_limite: perto.slice(0, 50),
        },
        error: null,
      };
    } catch (e) {
      console.error("painelAdmin", e);
      return erro("Não conseguimos montar o painel agora.");
    }
  });
