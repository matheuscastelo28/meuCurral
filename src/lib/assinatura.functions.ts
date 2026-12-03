/**
 * Assinatura dos planos pelo Mercado Pago: o navegador só pede pra começar,
 * conferir ou cancelar. Preço vem da tabela de planos do servidor, nunca do
 * navegador, e o plano da fazenda só muda com a confirmação do Mercado Pago.
 */
import { createServerFn } from "@tanstack/react-start";
import { getPlano } from "./planos";

type Contexto = {
  userId: string;
  email: string;
  nome: string;
  fazendaId: string;
  acessoTotal: boolean;
};

async function contexto(token: string | null): Promise<Contexto | null> {
  const { conexao } = await import("./pg.server");
  const sql = await conexao();
  if (!token) return null;
  const linhas: {
    user_id: string;
    email: string;
    nome: string | null;
    fazenda_id: string;
    acesso_total: boolean;
  }[] = await sql`
      select s.user_id, u.email, u.nome, f.id as fazenda_id, coalesce(f.acesso_total, false) as acesso_total
      from sessoes s
      join usuarios u on u.id = s.user_id
      join fazendas f on f.dono_id = s.user_id
      where s.token = ${token}
      order by f.created_at asc
      limit 1`;
  const l = linhas[0];
  return l
    ? {
        userId: l.user_id,
        email: l.email,
        nome: l.nome?.trim() || l.email.split("@")[0]!,
        fazendaId: l.fazenda_id,
        acessoTotal: l.acesso_total,
      }
    : null;
}

type AssinaturaResumo = {
  id: string;
  plano: string;
  periodo: string;
  valor: number;
  status: string;
  initPoint: string | null;
  criadaEm: string;
  /** Cancelada: o plano continua até esta data (fim do período já pago). */
  acessoAte: string | null;
  /** "mercadopago" (cartão, cobra sozinho) ou "asaas" (Pix ou boleto, o cliente paga cada cobrança). */
  provedor: string;
  formaPagamento: string | null;
  /** Pix/boleto: o plano está pago até esta data. */
  pagoAte: string | null;
  /** Pix/boleto: cobrança em aberto (link do Pix ou do boleto) e o vencimento dela. */
  pagamentoUrl: string | null;
  vencimento: string | null;
};

async function ultimaAssinatura(
  fazendaId: string,
): Promise<(AssinaturaResumo & { mpId: string | null; asaasId: string | null }) | null> {
  const { conexao } = await import("./pg.server");
  const sql = await conexao();
  const linhas: {
    id: string;
    plano: string;
    periodo: string;
    valor: string;
    status: string;
    init_point: string | null;
    mp_preapproval_id: string | null;
    created_at: Date;
    acesso_ate: Date | null;
    provedor: string;
    forma_pagamento: string | null;
    pago_ate: Date | null;
    pagamento_url: string | null;
    vencimento: string | null;
    asaas_assinatura_id: string | null;
  }[] = await sql`
    select id, plano, periodo, valor, status, init_point, mp_preapproval_id, created_at, acesso_ate,
           provedor, forma_pagamento, pago_ate, pagamento_url, asaas_assinatura_id,
           to_char(vencimento, 'YYYY-MM-DD') as vencimento
    from assinaturas where fazenda_id = ${fazendaId}
    order by (status = 'ativa') desc, created_at desc
    limit 1`;
  const a = linhas[0];
  return a
    ? {
        id: a.id,
        plano: a.plano,
        periodo: a.periodo,
        valor: Number(a.valor),
        status: a.status,
        initPoint: a.init_point,
        mpId: a.mp_preapproval_id,
        asaasId: a.asaas_assinatura_id,
        criadaEm: new Date(a.created_at).toISOString(),
        acessoAte: a.acesso_ate ? new Date(a.acesso_ate).toISOString() : null,
        provedor: a.provedor,
        formaPagamento: a.forma_pagamento,
        pagoAte: a.pago_ate ? new Date(a.pago_ate).toISOString() : null,
        pagamentoUrl: a.pagamento_url,
        vencimento: a.vencimento,
      }
    : null;
}

function semMpId(
  a: (AssinaturaResumo & { mpId: string | null; asaasId: string | null }) | null,
): AssinaturaResumo | null {
  if (!a) return null;
  return {
    id: a.id,
    plano: a.plano,
    periodo: a.periodo,
    valor: a.valor,
    status: a.status,
    initPoint: a.initPoint,
    criadaEm: a.criadaEm,
    acessoAte: a.acessoAte,
    provedor: a.provedor,
    formaPagamento: a.formaPagamento,
    pagoAte: a.pagoAte,
    pagamentoUrl: a.pagamentoUrl,
    vencimento: a.vencimento,
  };
}

function erro(mensagem: string) {
  return { data: null, error: { message: mensagem } };
}

/** Situação da assinatura da fazenda do usuário. */
export const minhaAssinatura = createServerFn({ method: "POST" })
  .inputValidator((dados: { token: string | null }) => dados)
  .handler(async ({ data }) => {
    try {
      const ctx = await contexto(data.token);
      if (!ctx) return erro("Não autenticado.");
      const { mercadoPagoConfigurado, encerrarPeriodosVencidos } =
        await import("./mercadopago.server");
      // Período pago de uma assinatura cancelada acabou? Volta ao Grátis já.
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      await encerrarPeriodosVencidos(sql, ctx.fazendaId);
      const { asaasConfigurado, pausarAtrasadas } = await import("./asaas.server");
      await pausarAtrasadas(sql, ctx.fazendaId);
      return {
        data: {
          configurado: mercadoPagoConfigurado(),
          pixBoletoConfigurado: asaasConfigurado(),
          acessoTotal: ctx.acessoTotal,
          email: ctx.email,
          assinatura: semMpId(await ultimaAssinatura(ctx.fazendaId)),
        },
        error: null,
      };
    } catch (e) {
      return erro(e instanceof Error ? e.message : "Erro ao consultar a assinatura.");
    }
  });

/** Cria a assinatura no Mercado Pago e devolve o link do checkout. */
export const iniciarAssinatura = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: { token: string | null; plano: string; email: string; periodo?: "mensal" | "anual" }) =>
      dados,
  )
  .handler(async ({ data }) => {
    try {
      const ctx = await contexto(data.token);
      if (!ctx) return erro("Não autenticado.");
      if (ctx.acessoTotal) return erro("Sua conta já tem acesso total — não precisa assinar.");
      const plano = getPlano(data.plano);
      if (plano.id !== data.plano || !plano.valorMensal) {
        return erro("Esse plano não tem assinatura online.");
      }
      const anual = data.periodo === "anual";
      const valor = anual ? plano.valorAnual : plano.valorMensal;
      if (!valor) return erro("Esse plano não tem cobrança anual.");
      const email = data.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return erro("Informe um e-mail válido.");

      const atual = await ultimaAssinatura(ctx.fazendaId);
      if (atual?.status === "ativa") {
        return erro("Você já tem uma assinatura ativa. Cancele a atual antes de trocar de plano.");
      }

      const { mercadoPago, urlDoSistema } = await import("./mercadopago.server");
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      const pre = await mercadoPago.criarAssinatura({
        motivo: `Curral Online — Plano ${plano.nome}${anual ? " (anual)" : ""}`,
        referencia: `fazenda:${ctx.fazendaId};plano:${plano.id}`,
        email,
        valor,
        anual,
        voltarPara: `${urlDoSistema()}/config?assinatura=retorno`,
      });
      if (!pre.init_point) return erro("O Mercado Pago não devolveu o link de pagamento.");

      // Assinaturas pendentes antigas da fazenda ficam pra trás — também no
      // Mercado Pago, pra um link de pagamento velho não virar uma segunda
      // cobrança depois.
      const antigas: { mp_preapproval_id: string | null }[] = await sql`
        select mp_preapproval_id from assinaturas
        where fazenda_id = ${ctx.fazendaId} and status = 'pendente'`;
      await Promise.all(
        antigas
          .map((a) => a.mp_preapproval_id)
          .filter((id): id is string => !!id && id !== pre.id)
          .map((id) => mercadoPago.cancelar(id).catch(() => null)),
      );
      await sql`
        update assinaturas set status = 'cancelada', updated_at = now()
        where fazenda_id = ${ctx.fazendaId} and status = 'pendente'`;
      await sql`
        insert into assinaturas (fazenda_id, plano, periodo, valor, mp_preapproval_id, init_point, payer_email, status)
        values (${ctx.fazendaId}, ${plano.id}, ${anual ? "anual" : "mensal"}, ${valor}, ${pre.id},
                ${pre.init_point}, ${email}, 'pendente')`;
      return { data: { initPoint: pre.init_point }, error: null };
    } catch (e) {
      return erro(e instanceof Error ? e.message : "Erro ao iniciar a assinatura.");
    }
  });

/** Confere no Mercado Pago o status da assinatura (volta do checkout). */
export const sincronizarAssinatura = createServerFn({ method: "POST" })
  .inputValidator((dados: { token: string | null }) => dados)
  .handler(async ({ data }) => {
    try {
      const ctx = await contexto(data.token);
      if (!ctx) return erro("Não autenticado.");
      const atual = await ultimaAssinatura(ctx.fazendaId);
      if (atual?.provedor === "asaas" && atual.asaasId) {
        const { sincronizarAsaas } = await import("./asaas.server");
        const { conexao } = await import("./pg.server");
        const status = await sincronizarAsaas(await conexao(), atual.asaasId);
        return { data: { status }, error: null };
      }
      if (!atual?.mpId) return { data: { status: null as string | null }, error: null };
      const { mercadoPago, aplicarPreapproval } = await import("./mercadopago.server");
      const { conexao } = await import("./pg.server");
      const pre = await mercadoPago.buscar(atual.mpId);
      const status = await aplicarPreapproval(await conexao(), pre);
      return { data: { status }, error: null };
    } catch (e) {
      return erro(e instanceof Error ? e.message : "Erro ao conferir a assinatura.");
    }
  });

/** Cancela a assinatura no Mercado Pago; o plano volta ao Grátis. */
export const cancelarAssinatura = createServerFn({ method: "POST" })
  .inputValidator((dados: { token: string | null }) => dados)
  .handler(async ({ data }) => {
    try {
      const ctx = await contexto(data.token);
      if (!ctx) return erro("Não autenticado.");
      const atual = await ultimaAssinatura(ctx.fazendaId);
      if (atual?.provedor === "asaas" && atual.asaasId) {
        if (atual.status !== "ativa" && atual.status !== "pausada" && atual.status !== "pendente") {
          return erro("Não há assinatura ativa para cancelar.");
        }
        const { asaas, sincronizarAsaas } = await import("./asaas.server");
        const { conexao } = await import("./pg.server");
        const sql = await conexao();
        // Guarda até quando já foi pago antes de cancelar; depois o plano segue até lá.
        await sql`
          update assinaturas set status = 'cancelada',
            acesso_ate = case when pago_ate > now() then pago_ate else null end,
            pagamento_url = null, vencimento = null, updated_at = now()
          where id = ${atual.id}`;
        const abertas = await asaas.cobrancas(atual.asaasId).catch(() => []);
        await asaas.cancelarAssinatura(atual.asaasId);
        // Cobranças em aberto não podem ficar para o cliente pagar sem querer.
        await Promise.all(
          abertas
            .filter((c) => c.status === "PENDING" || c.status === "OVERDUE")
            .map((c) => asaas.removerCobranca(c.id).catch(() => null)),
        );
        const status = await sincronizarAsaas(sql, atual.asaasId);
        const depois = await ultimaAssinatura(ctx.fazendaId);
        return { data: { status, acessoAte: depois?.acessoAte ?? null }, error: null };
      }
      if (!atual?.mpId || (atual.status !== "ativa" && atual.status !== "pausada")) {
        return erro("Não há assinatura ativa para cancelar.");
      }
      const { mercadoPago, aplicarPreapproval, fimDoPeriodoPago } =
        await import("./mercadopago.server");
      const { conexao } = await import("./pg.server");
      const sql = await conexao();
      // Antes de cancelar: a data da próxima cobrança some depois do cancelamento.
      if (atual.status === "ativa") {
        const antes = await mercadoPago.buscar(atual.mpId).catch(() => null);
        const linha: { periodo: string; ativada_em: Date | null; created_at: Date }[] = await sql`
          select periodo, ativada_em, created_at from assinaturas where id = ${atual.id}`;
        const fim = linha[0] ? fimDoPeriodoPago(antes, linha[0]) : null;
        if (fim) {
          await sql`update assinaturas set acesso_ate = ${fim}, updated_at = now()
                    where id = ${atual.id}`;
        }
      }
      const pre = await mercadoPago.cancelar(atual.mpId);
      const status = await aplicarPreapproval(sql, pre);
      const depois = await ultimaAssinatura(ctx.fazendaId);
      return { data: { status, acessoAte: depois?.acessoAte ?? null }, error: null };
    } catch (e) {
      return erro(e instanceof Error ? e.message : "Erro ao cancelar a assinatura.");
    }
  });

/**
 * Começa uma assinatura paga por Pix ou boleto (Asaas) e devolve o link da
 * primeira cobrança. O CPF/CNPJ vai só para o Asaas, que emite a cobrança
 * em nome do cliente; não é guardado aqui.
 */
export const iniciarAssinaturaAsaas = createServerFn({ method: "POST" })
  .inputValidator(
    (dados: {
      token: string | null;
      plano: string;
      periodo?: "mensal" | "anual";
      forma: "pix" | "boleto";
      cpfCnpj: string;
    }) => dados,
  )
  .handler(async ({ data }) => {
    try {
      const ctx = await contexto(data.token);
      if (!ctx) return erro("Não autenticado.");
      if (ctx.acessoTotal) return erro("Sua conta já tem acesso total — não precisa assinar.");
      const plano = getPlano(data.plano);
      if (plano.id !== data.plano || !plano.valorMensal) {
        return erro("Esse plano não tem assinatura online.");
      }
      const anual = data.periodo === "anual";
      const valor = anual ? plano.valorAnual : plano.valorMensal;
      if (!valor) return erro("Esse plano não tem cobrança anual.");
      if (data.forma !== "pix" && data.forma !== "boleto") return erro("Escolha Pix ou boleto.");

      const { asaas, cpfCnpjValido, hojeFortaleza, sincronizarAsaas } =
        await import("./asaas.server");
      const cpfCnpj = cpfCnpjValido(data.cpfCnpj);
      if (!cpfCnpj) return erro("Informe um CPF ou CNPJ válido, só números.");

      const atual = await ultimaAssinatura(ctx.fazendaId);
      if (atual?.status === "ativa") {
        return erro("Você já tem uma assinatura ativa. Cancele a atual antes de trocar de plano.");
      }

      const { conexao } = await import("./pg.server");
      const sql = await conexao();

      // Pendentes antigas (cartão ou Pix/boleto) ficam pra trás, também lá fora.
      const antigas: {
        id: string;
        provedor: string;
        mp_preapproval_id: string | null;
        asaas_assinatura_id: string | null;
        asaas_cliente_id: string | null;
      }[] = await sql`
        select id, provedor, mp_preapproval_id, asaas_assinatura_id, asaas_cliente_id
        from assinaturas where fazenda_id = ${ctx.fazendaId} and status = 'pendente'`;
      const { mercadoPago } = await import("./mercadopago.server");
      for (const a of antigas) {
        if (a.provedor === "asaas" && a.asaas_assinatura_id) {
          await asaas.cancelarAssinatura(a.asaas_assinatura_id).catch(() => null);
        } else if (a.mp_preapproval_id) {
          await mercadoPago.cancelar(a.mp_preapproval_id).catch(() => null);
        }
      }
      await sql`
        update assinaturas set status = 'cancelada', pagamento_url = null, vencimento = null,
          updated_at = now()
        where fazenda_id = ${ctx.fazendaId} and status = 'pendente'`;

      const referencia = `fazenda:${ctx.fazendaId};plano:${plano.id}`;
      const cliente = await asaas.criarCliente({
        nome: ctx.nome,
        email: ctx.email,
        cpfCnpj,
        referencia: `fazenda:${ctx.fazendaId}`,
      });
      const remota = await asaas.criarAssinatura({
        clienteId: cliente.id,
        forma: data.forma === "pix" ? "PIX" : "BOLETO",
        valor,
        primeiroVencimento: hojeFortaleza(),
        anual,
        descricao: `Curral Online — Plano ${plano.nome}${anual ? " (anual)" : ""}`,
        referencia,
      });
      await sql`
        insert into assinaturas
          (fazenda_id, plano, periodo, valor, payer_email, status, provedor,
           asaas_assinatura_id, asaas_cliente_id, forma_pagamento)
        values (${ctx.fazendaId}, ${plano.id}, ${anual ? "anual" : "mensal"}, ${valor}, ${ctx.email},
                'pendente', 'asaas', ${remota.id}, ${cliente.id}, ${data.forma})`;

      // A primeira cobrança é gerada na hora; se ainda não apareceu, o botão
      // "Conferir" da tela de plano busca depois.
      let url: string | null = null;
      for (let i = 0; i < 3 && !url; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, 800));
        await sincronizarAsaas(sql, remota.id).catch(() => null);
        const nova = await ultimaAssinatura(ctx.fazendaId);
        url = nova?.pagamentoUrl ?? null;
      }
      return { data: { pagamentoUrl: url }, error: null };
    } catch (e) {
      return erro(e instanceof Error ? e.message : "Erro ao iniciar a assinatura.");
    }
  });
