/**
 * Integração com o Asaas (assinatura paga por Pix ou boleto).
 *
 * Configuração (variáveis de ambiente, nunca no código):
 *   ASAAS_API_KEY        — chave de API da conta Asaas (a de testes começa com $aact_hmlg_)
 *   ASAAS_WEBHOOK_TOKEN  — token que você escolhe e cadastra também no webhook do Asaas
 *   ASAAS_ENV            — "sandbox" (testes) ou "production"; padrão: production só no deploy de produção
 *   ASAAS_API_URL        — só pra testes locais; substitui o endereço da API
 *
 * Diferente do cartão, Pix e boleto não cobram sozinhos: todo período o Asaas
 * gera uma cobrança e avisa o cliente; o plano vale até o fim do período pago
 * (pago_ate) mais uma tolerância. Passou disso sem pagar, a assinatura fica
 * "pausada" e a fazenda volta ao Grátis, voltando ao plano quando pagar.
 * O status é sempre lido da API do Asaas: o aviso do webhook só diz "olhe a
 * assinatura X", então um aviso forjado não libera nada.
 */
import { timingSafeEqual } from "node:crypto";
import type { Sql } from "./pg.server";
import { voltarAoGratis } from "./mercadopago.server";

/** Dias de tolerância depois do fim do período pago antes de pausar o plano. */
export const TOLERANCIA_DIAS = 5;

const PAGO = new Set(["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"]);

export type CobrancaAsaas = {
  id: string;
  status: string;
  value: number;
  dueDate: string;
  invoiceUrl?: string | null;
  bankSlipUrl?: string | null;
  subscription?: string | null;
  deleted?: boolean;
};

type AssinaturaAsaas = { id: string; status: string; deleted?: boolean };

function chave(): string | null {
  const bruto = process.env["ASAAS_API_KEY"];
  if (!bruto) return null;
  const limpo = bruto
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .trim();
  return limpo || null;
}

export function asaasConfigurado() {
  return !!chave();
}

export function ambienteAsaas(): "sandbox" | "production" {
  const env = process.env["ASAAS_ENV"]?.toLowerCase();
  if (env === "sandbox" || env === "production") return env;
  return process.env["VERCEL_ENV"] === "production" ? "production" : "sandbox";
}

function urlApi() {
  const fixa = process.env["ASAAS_API_URL"];
  if (fixa) return fixa.replace(/\/$/, "");
  return ambienteAsaas() === "production"
    ? "https://api.asaas.com/v3"
    : "https://api-sandbox.asaas.com/v3";
}

async function chamar<T>(
  metodo: "GET" | "POST" | "DELETE",
  caminho: string,
  corpo?: unknown,
): Promise<T> {
  const token = chave();
  if (!token) throw new Error("O pagamento por Pix e boleto ainda não está configurado.");
  const resposta = await fetch(`${urlApi()}${caminho}`, {
    method: metodo,
    headers: {
      access_token: token,
      "Content-Type": "application/json",
      "User-Agent": "CurralOnline",
    },
    ...(corpo !== undefined ? { body: JSON.stringify(corpo) } : {}),
  });
  const json = (await resposta.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resposta.ok) {
    const erros = Array.isArray(json["errors"])
      ? (json["errors"] as { description?: string }[])
      : [];
    const detalhe = erros[0]?.description ? `: ${erros[0].description}` : "";
    console.error(
      `[asaas] ${metodo} ${caminho} -> ${resposta.status}`,
      JSON.stringify(json["errors"]),
    );
    if (resposta.status === 401) {
      throw new Error(
        "O pagamento por Pix e boleto está com a credencial inválida. Já fomos avisados; tente de novo mais tarde.",
      );
    }
    throw new Error(`O Asaas recusou a operação (${resposta.status})${detalhe}.`);
  }
  return json as T;
}

export const asaas = {
  criarCliente(d: { nome: string; email: string; cpfCnpj: string; referencia: string }) {
    return chamar<{ id: string }>("POST", "/customers", {
      name: d.nome,
      email: d.email,
      cpfCnpj: d.cpfCnpj,
      externalReference: d.referencia,
    });
  },
  criarAssinatura(d: {
    clienteId: string;
    forma: "PIX" | "BOLETO";
    valor: number;
    primeiroVencimento: string;
    anual: boolean;
    descricao: string;
    referencia: string;
  }) {
    return chamar<AssinaturaAsaas>("POST", "/subscriptions", {
      customer: d.clienteId,
      billingType: d.forma,
      value: d.valor,
      nextDueDate: d.primeiroVencimento,
      cycle: d.anual ? "YEARLY" : "MONTHLY",
      description: d.descricao,
      externalReference: d.referencia,
    });
  },
  buscarAssinatura(id: string) {
    return chamar<AssinaturaAsaas>("GET", `/subscriptions/${encodeURIComponent(id)}`);
  },
  async cobrancas(assinaturaId: string): Promise<CobrancaAsaas[]> {
    const r = await chamar<{ data?: CobrancaAsaas[] }>(
      "GET",
      `/subscriptions/${encodeURIComponent(assinaturaId)}/payments?limit=100`,
    );
    return (r.data ?? []).filter((c) => !c.deleted);
  },
  cancelarAssinatura(id: string) {
    return chamar<{ deleted?: boolean }>("DELETE", `/subscriptions/${encodeURIComponent(id)}`);
  },
  removerCobranca(id: string) {
    return chamar<{ deleted?: boolean }>("DELETE", `/payments/${encodeURIComponent(id)}`);
  },
};

/** Compara o token do webhook sem vazar por tempo de resposta. */
export function webhookAsaasAutentico(cabecalhos: Headers): "valido" | "invalido" | "sem_token" {
  const esperado = process.env["ASAAS_WEBHOOK_TOKEN"];
  if (!esperado) return "sem_token";
  const recebido = cabecalhos.get("asaas-access-token") ?? "";
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b) ? "valido" : "invalido";
}

/** CPF ou CNPJ com os dígitos verificadores certos (só números na saída). */
export function cpfCnpjValido(texto: string): string | null {
  const n = texto.replace(/\D/g, "");
  if (/^(\d)\1+$/.test(n)) return null;
  const digito = (base: string, pesos: number[]) => {
    const soma = base.split("").reduce((s, d, i) => s + Number(d) * pesos[i]!, 0);
    const r = (soma * 10) % 11;
    return r === 10 ? 0 : r;
  };
  if (n.length === 11) {
    const d1 = digito(n.slice(0, 9), [10, 9, 8, 7, 6, 5, 4, 3, 2]);
    const d2 = digito(n.slice(0, 10), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    return d1 === Number(n[9]) && d2 === Number(n[10]) ? n : null;
  }
  if (n.length === 14) {
    const d1 = digito(n.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    const d2 = digito(n.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    return d1 === Number(n[12]) && d2 === Number(n[13]) ? n : null;
  }
  return null;
}

/** Hoje no fuso de Fortaleza, como AAAA-MM-DD (data do primeiro vencimento). */
export function hojeFortaleza(agora = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Fortaleza",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(agora);
}

function somarMeses(d: Date, meses: number): Date {
  const r = new Date(d);
  r.setUTCMonth(r.getUTCMonth() + meses);
  return r;
}

const DIA_MS = 86_400_000;

type LinhaAssinatura = {
  id: string;
  fazenda_id: string;
  plano: string;
  periodo: string;
  status: string;
  pago_ate: Date | null;
  acesso_ate: Date | null;
};

/**
 * Lê a assinatura e as cobranças no Asaas e leva o resultado pro banco:
 * registra cada cobrança paga (uma vez só), guarda a cobrança em aberto e
 * decide o status e o plano da fazenda. Devolve o status interno.
 */
export async function sincronizarAsaas(
  sql: Sql,
  asaasId: string,
  agora = new Date(),
): Promise<string | null> {
  const linhas: LinhaAssinatura[] = await sql`
    select id, fazenda_id, plano, periodo, status, pago_ate, acesso_ate
    from assinaturas where asaas_assinatura_id = ${asaasId}`;
  const a = linhas[0];
  if (!a) return null;
  const meses = a.periodo === "anual" ? 12 : 1;

  const [remota, cobrancas] = await Promise.all([
    asaas.buscarAssinatura(asaasId).catch(() => null),
    asaas.cobrancas(asaasId),
  ]);

  // Cobranças pagas, da mais antiga para a mais nova.
  let pagoAte = a.pago_ate ? new Date(a.pago_ate) : null;
  const pagas = cobrancas
    .filter((c) => PAGO.has(c.status))
    .sort((x, y) => x.dueDate.localeCompare(y.dueDate));
  for (const c of pagas) {
    const novo = await sql`
      insert into pagamentos_assinatura (pagamento_id, assinatura_id, valor, vencimento)
      values (${c.id}, ${a.id}, ${c.value}, ${c.dueDate})
      on conflict (pagamento_id) do nothing returning pagamento_id`;
    if (novo.length === 0) continue;
    const vencimento = new Date(`${c.dueDate}T12:00:00Z`);
    const base = pagoAte && pagoAte > vencimento ? pagoAte : vencimento;
    pagoAte = somarMeses(base, meses);
  }

  // A cobrança em aberto mais antiga é a que o cliente precisa pagar.
  const aberta = cobrancas
    .filter((c) => c.status === "PENDING" || c.status === "OVERDUE")
    .sort((x, y) => x.dueDate.localeCompare(y.dueDate))[0];

  const canceladaFora = !!remota && (remota.deleted || remota.status !== "ACTIVE");
  let status = a.status;
  let acessoAte = a.acesso_ate;
  if (a.status === "cancelada" || canceladaFora) {
    status = "cancelada";
    if (!acessoAte && pagoAte && pagoAte > agora) acessoAte = pagoAte;
  } else if (pagoAte) {
    status = pagoAte.getTime() + TOLERANCIA_DIAS * DIA_MS > agora.getTime() ? "ativa" : "pausada";
  } else {
    status = "pendente";
  }
  const aindaPago = status === "cancelada" && !!acessoAte && acessoAte > agora;

  await sql.begin(async (tx) => {
    await tx`
      update assinaturas set
        status = ${status},
        pago_ate = ${pagoAte},
        acesso_ate = ${status === "cancelada" ? acessoAte : null},
        pagamento_url = ${aberta ? (aberta.invoiceUrl ?? aberta.bankSlipUrl ?? null) : null},
        vencimento = ${aberta ? aberta.dueDate : null},
        ativada_em = case when ${status === "ativa"} then coalesce(ativada_em, now()) else ativada_em end,
        updated_at = now()
      where id = ${a.id}`;
    if (status === "ativa") {
      await tx`update fazendas set plano = ${a.plano}, updated_at = now() where id = ${a.fazenda_id}`;
    } else if (status === "pausada" || (status === "cancelada" && !aindaPago)) {
      const outras: { n: number }[] = await tx`
        select count(*)::int as n from assinaturas
        where fazenda_id = ${a.fazenda_id} and status = 'ativa' and id <> ${a.id}`;
      if ((outras[0]?.n ?? 0) === 0) await voltarAoGratis(tx, a.fazenda_id, a.plano);
    }
  });
  return status;
}

/**
 * Pix e boleto sem pagamento depois do fim do período mais a tolerância:
 * pausa a assinatura e a fazenda volta ao Grátis. Só olha o banco (sem chamar
 * o Asaas); roda na tarefa diária e ao abrir a tela de plano. Devolve quantas.
 */
export async function pausarAtrasadas(
  sql: Sql,
  fazendaId?: string,
  agora = new Date(),
): Promise<number> {
  const limite = new Date(agora.getTime() - TOLERANCIA_DIAS * DIA_MS);
  const atrasadas: { id: string; fazenda_id: string; plano: string }[] = await sql`
    select id, fazenda_id, plano from assinaturas
    where provedor = 'asaas' and status = 'ativa' and pago_ate is not null and pago_ate <= ${limite}
      ${fazendaId ? sql`and fazenda_id = ${fazendaId}` : sql``}`;
  for (const a of atrasadas) {
    await sql.begin(async (tx) => {
      await tx`update assinaturas set status = 'pausada', updated_at = now() where id = ${a.id}`;
      const outras: { n: number }[] = await tx`
        select count(*)::int as n from assinaturas
        where fazenda_id = ${a.fazenda_id} and status = 'ativa' and id <> ${a.id}`;
      if ((outras[0]?.n ?? 0) === 0) await voltarAoGratis(tx, a.fazenda_id, a.plano);
    });
  }
  return atrasadas.length;
}
