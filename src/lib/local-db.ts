/**
 * Camada de dados do app — fala sempre com o Postgres (ver src/lib/pg.server.ts
 * e src/lib/dados.functions.ts). Sem fallback em localStorage: se DATABASE_URL
 * não estiver configurada, as chamadas retornam erro em vez de gravar no
 * navegador.
 *
 * API exposta: `db.from("tabela").select(...)`, `.insert(...)`, `.update(...)`,
 * `.delete()` e `db.auth.*`.
 */

import {
  consultar,
  cadastrar,
  entrar,
  usuarioAtual,
  sair,
  atualizarUsuario,
  excluirConta,
  enviarCodigoVerificacao,
  verificarCodigoEmail,
  registrarDestinacaoLeite,
  registrarFabricacaoDerivado,
  registrarVenda,
  marcarLancamentosRecebidos,
  registrarPesagemLote,
  registrarVendaLote,
  venderAnimal,
  estornarVenda,
  criarConta,
  marcarParcelaPaga,
  cancelarConta,
  editarLancamento,
  editarConta,
  editarParcela,
  atualizarEstagios,
  type FiltroRemoto,
} from "@/lib/dados.functions";
import {
  cancelarAssinatura,
  iniciarAssinatura,
  minhaAssinatura,
  sincronizarAssinatura,
} from "@/lib/assinatura.functions";
import {
  souAdmin,
  avisosParaMim,
  listarAvisosAdmin,
  publicarAviso,
  encerrarAviso,
} from "@/lib/avisos-oficiais.functions";
import { listarValidacoes, validarProtocolo } from "@/lib/protocolos.functions";
import {
  statusPush,
  salvarAssinaturaPush,
  removerAssinaturaPush,
  testarPush,
  salvarAparelhoApp,
  removerAparelhoApp,
} from "@/lib/push.functions";
import { guardarTokenAparelho, tokenAparelhoSalvo } from "@/lib/push-app";
import {
  minhasFazendas,
  listarEquipe,
  convidarMembro,
  cancelarConvite,
  reenviarConvite,
  removerMembro,
  verConvite,
  aceitarConvite,
  relatorioVeterinario,
} from "@/lib/equipe.functions";

const CHAVE_TOKEN = "mcd:pg-token";

export type Registro = Record<string, any>;

const PADROES: Record<string, () => Registro> = {
  perfis: () => ({
    nome: null,
    email: null,
    objetivo: null,
    unidade_peso: "kg",
    moeda: "BRL",
    inicio_semana: 0,
    alerta_vacina: true,
    alerta_pesagem: true,
    alerta_parto: true,
    estagio_automatico: true,
    aviso_email: true,
  }),
  fazendas: () => ({
    cidade: null,
    estado: null,
    plano: "gratis",
    produtos_leite: ["leite"],
  }),
  animais: () => ({
    brinco: null,
    especie: "bovino",
    raca: null,
    sexo: "femea",
    categoria: "vaca",
    status: "ativo",
    nascimento: null,
    peso_kg: null,
    lote: null,
    mae: null,
    pai: null,
    observacoes: null,
  }),
  manejos: () => ({
    proxima_data: null,
    descricao: null,
    valor: null,
    animal_id: null,
  }),
  producao_leite: () => ({
    turno: "manha",
    produto: "leite",
    observacoes: null,
    animal_id: null,
    lote: null,
  }),
  reproducao: () => ({
    previsao_parto: null,
    touro: null,
    resultado: null,
    observacoes: null,
  }),
  financeiro_lancamentos: () => ({
    categoria: null,
    forma_pagamento: "dinheiro",
    parcelas: null,
    lote: null,
  }),
  eventos_agenda: () => ({
    concluido: false,
    observacoes: null,
    animal_id: null,
    tipo: "outro",
  }),
};

interface Resposta {
  data: any[];
  error: { message: string } | null;
  count: number;
}

interface RespostaUnica {
  data: any;
  error: { message: string } | null;
}

function temNavegador() {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function tokenSessao(): string | null {
  if (!temNavegador()) return null;
  return window.localStorage.getItem(CHAVE_TOKEN);
}

function guardarToken(token: string | null) {
  if (!temNavegador()) return;
  if (token) window.localStorage.setItem(CHAVE_TOKEN, token);
  else window.localStorage.removeItem(CHAVE_TOKEN);
}

// ---------------------------------------------------------------------------
// Consultas
// ---------------------------------------------------------------------------

class Consulta implements PromiseLike<Resposta> {
  private filtrosRemotos: FiltroRemoto[] = [];
  private ordenacao: { coluna: string; asc: boolean } | null = null;
  private limiteLinhas: number | null = null;
  private modo: "select" | "insert" | "update" | "delete" = "select";
  private valores: Registro | Registro[] | null = null;
  private contagem = false;
  private apenasContagem = false;
  private colunas = "*";
  private umUnico: "single" | "maybe" | null = null;

  constructor(private tabela: string) {}

  select(colunas = "*", opcoes?: { count?: "exact"; head?: boolean }) {
    if (this.modo === "select") {
      this.colunas = colunas;
      this.contagem = !!opcoes?.count;
      this.apenasContagem = !!opcoes?.head;
    }
    return this;
  }

  insert(valores: Registro | Registro[]) {
    this.modo = "insert";
    this.valores = valores;
    return this;
  }

  update(valores: Registro) {
    this.modo = "update";
    this.valores = valores;
    return this;
  }

  delete() {
    this.modo = "delete";
    return this;
  }

  eq(coluna: string, valor: unknown) {
    this.filtrosRemotos.push({ coluna, operador: "eq", valor });
    return this;
  }

  neq(coluna: string, valor: unknown) {
    this.filtrosRemotos.push({ coluna, operador: "neq", valor });
    return this;
  }

  gte(coluna: string, valor: string | number) {
    this.filtrosRemotos.push({ coluna, operador: "gte", valor });
    return this;
  }

  lte(coluna: string, valor: string | number) {
    this.filtrosRemotos.push({ coluna, operador: "lte", valor });
    return this;
  }

  in(coluna: string, valores: unknown[]) {
    this.filtrosRemotos.push({ coluna, operador: "in", valor: valores });
    return this;
  }

  /** Suporta apenas o formato `not(coluna, "in", "(a,b)")`, usado no app. */
  not(coluna: string, operador: string, valor: string) {
    if (operador === "in") {
      const lista = valor
        .replace(/^\(/, "")
        .replace(/\)$/, "")
        .split(",")
        .map((v) => v.trim());
      this.filtrosRemotos.push({ coluna, operador: "notIn", valor: lista });
    } else {
      this.filtrosRemotos.push({ coluna, operador: "neq", valor });
    }
    return this;
  }

  order(coluna: string, opcoes?: { ascending?: boolean }) {
    this.ordenacao = { coluna, asc: opcoes?.ascending !== false };
    return this;
  }

  limit(quantidade: number) {
    this.limiteLinhas = quantidade;
    return this;
  }

  single(): PromiseLike<RespostaUnica> {
    this.umUnico = "single";
    return this as unknown as PromiseLike<RespostaUnica>;
  }

  maybeSingle(): PromiseLike<RespostaUnica> {
    this.umUnico = "maybe";
    return this as unknown as PromiseLike<RespostaUnica>;
  }

  private async executar(): Promise<any> {
    let valores = this.valores;
    if (this.modo === "insert" && valores) {
      const padroes = PADROES[this.tabela]?.() ?? {};
      const aplicar = (v: Registro) => ({ ...padroes, ...v });
      valores = Array.isArray(valores) ? valores.map(aplicar) : aplicar(valores);
    }
    const resposta = await consultar({
      data: {
        token: tokenSessao(),
        tabela: this.tabela,
        modo: this.modo,
        colunas: this.colunas,
        filtros: this.filtrosRemotos,
        ordenacao: this.ordenacao,
        limite: this.limiteLinhas,
        valores,
        apenasContagem: this.apenasContagem,
        umUnico: this.umUnico,
      },
    });
    if (this.umUnico) return { data: resposta.data ?? null, error: resposta.error };
    return resposta;
  }

  then<TResult1 = Resposta, TResult2 = never>(
    resolve?: ((valor: Resposta) => TResult1 | PromiseLike<TResult1>) | null,
    reject?: ((motivo: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.executar()
      .then((r) => r as Resposta)
      .then(resolve, reject)
      .catch((erro: unknown) => {
        const resposta: Resposta = {
          data: [],
          count: 0,
          error: { message: erro instanceof Error ? erro.message : "Erro de dados" },
        };
        return Promise.resolve(resposta).then(resolve, reject);
      });
  }
}

// ---------------------------------------------------------------------------
// Autenticação (sempre via Postgres, sessão guardada por token)
// ---------------------------------------------------------------------------

export interface UsuarioSessao {
  id: string;
  email: string;
  user_metadata: { nome: string | null; objetivo: string | null };
}

type EventoAuth = "SIGNED_IN" | "SIGNED_OUT" | "USER_UPDATED" | "INITIAL_SESSION";

const ouvintes = new Set<(evento: EventoAuth) => void>();

function avisar(evento: EventoAuth) {
  for (const ouvinte of ouvintes) ouvinte(evento);
}

const auth = {
  async getUser() {
    const r = await usuarioAtual({ data: { token: tokenSessao() } });
    return { data: { user: r.data.user ?? null }, error: r.error };
  },

  async getSession() {
    const { data } = await auth.getUser();
    return {
      data: { session: data.user ? { user: data.user, access_token: tokenSessao() ?? "" } : null },
      error: null,
    };
  },

  async signUp(params: {
    email: string;
    password: string;
    nomeFazenda: string;
    cidade?: string | null;
    estado?: string | null;
    options?: {
      emailRedirectTo?: string;
      data?: { nome?: string | null; objetivo?: string | null };
    };
  }) {
    // Não loga automaticamente: a conta só ganha sessão depois que o e-mail
    // é confirmado com o código de 6 dígitos (ver auth.verificarCodigo).
    return cadastrar({
      data: {
        email: params.email,
        senha: params.password,
        nome: params.options?.data?.nome ?? null,
        objetivo: params.options?.data?.objetivo ?? null,
        nomeFazenda: params.nomeFazenda,
        cidade: params.cidade ?? null,
        estado: params.estado ?? null,
      },
    });
  },

  async signInWithPassword(params: { email: string; password: string }) {
    const r = await entrar({ data: { email: params.email, senha: params.password } });
    if (!r.error && r.data.session) {
      guardarToken(r.data.session.access_token);
      avisar("SIGNED_IN");
    }
    return r;
  },

  /** Confirma o código de 6 dígitos e, se estiver certo, já cria a sessão. */
  async verificarCodigo(params: { email: string; codigo: string }) {
    const r = await verificarCodigoEmail({ data: { email: params.email, codigo: params.codigo } });
    if (!r.error && r.data.session) {
      guardarToken(r.data.session.access_token);
      avisar("SIGNED_IN");
    }
    return r;
  },

  /** Pede um novo código de verificação (sujeito a cooldown de 60s no servidor). */
  async reenviarCodigo(params: { email: string }) {
    return enviarCodigoVerificacao({ data: { email: params.email } });
  },

  async signOut(opcoes?: { scope?: string }) {
    // App Android: quem saiu da conta deixa de receber os avisos dela neste
    // celular. Ao entrar de novo, o app se cadastra sozinho.
    const aparelho = tokenAparelhoSalvo();
    if (aparelho) {
      await removerAparelhoApp({ data: { token: tokenSessao(), aparelho } }).catch(() => null);
      guardarTokenAparelho(null);
    }
    await sair({
      data: { token: tokenSessao(), escopo: opcoes?.scope === "global" ? "global" : "local" },
    });
    guardarToken(null);
    avisar("SIGNED_OUT");
    return { error: null };
  },

  async updateUser(valores: { password?: string; email?: string; data?: Registro }) {
    const r = await atualizarUsuario({
      data: {
        token: tokenSessao(),
        ...(valores.password ? { password: valores.password } : {}),
        ...(valores.email ? { email: valores.email } : {}),
      },
    });
    if (!r.error) avisar("USER_UPDATED");
    return r;
  },

  async resetPasswordForEmail(_email: string, _opcoes?: { redirectTo?: string }) {
    // Sem envio de e-mail; a tela mostra a mensagem neutra de sempre.
    return { data: {}, error: null };
  },

  onAuthStateChange(callback: (evento: EventoAuth) => void) {
    ouvintes.add(callback);
    return {
      data: {
        subscription: {
          unsubscribe() {
            ouvintes.delete(callback);
          },
        },
      },
    };
  },
};

export const db = {
  from(tabela: string) {
    return new Consulta(tabela);
  },
  auth,
  leite: {
    /** Fabricação de derivado + leite usado (destinação ligada a ela). */
    async registrarFabricacao(params: {
      fazendaId: string;
      produto: string;
      data: string;
      quantidade: number;
      leiteUsado?: number | null;
      custoInsumos?: number | null;
      observacoes?: string | null;
    }) {
      return registrarFabricacaoDerivado({ data: { token: tokenSessao(), ...params } });
    },
    /** Substitui a destinação do dia inteiro pela lista enviada. */
    async registrarDestinacao(params: {
      fazendaId: string;
      data: string;
      destinos: { destino: string; quantidade: number; observacoes?: string | null }[];
    }) {
      return registrarDestinacaoLeite({ data: { token: tokenSessao(), ...params } });
    },
    /**
     * Registra a venda e já cria o "a receber" no financeiro. Se `animalId`
     * for informado, marca o animal como vendido na mesma transação — ou
     * tudo persiste, ou nada persiste (sem venda "órfã" se essa etapa
     * falhar).
     */
    async registrarVenda(params: {
      fazendaId: string;
      produto?: string;
      quantidade: number;
      unidade?: string;
      precoUnitario: number;
      comprador?: string | null;
      data: string;
      pago?: boolean;
      formaPagamento?: string;
      parcelas?: number | null;
      animalId?: string | undefined;
      pesoAtualizado?: number;
    }) {
      return registrarVenda({ data: { token: tokenSessao(), ...params } });
    },
    /** Marca um ou mais lançamentos "a receber" como recebidos de uma vez. */
    async marcarRecebido(ids: string[]) {
      return marcarLancamentosRecebidos({ data: { token: tokenSessao(), ids } });
    },
  },
  engorda: {
    /** Registra a pesagem de vários animais do lote numa transação só. */
    async registrarPesagemLote(params: {
      fazendaId: string;
      data: string;
      pesagens: { animalId: string; peso: number }[];
    }) {
      return registrarPesagemLote({ data: { token: tokenSessao(), ...params } });
    },
    /**
     * Vende todos os animais em engorda de um lote numa venda só (um
     * lançamento financeiro, uma linha em vendas, todos os animais do lote
     * marcados como vendidos) — ou tudo persiste, ou nada persiste.
     */
    async registrarVendaLote(params: {
      fazendaId: string;
      lote: string;
      precoUnitario: number;
      comprador?: string | null;
      data: string;
      pago?: boolean;
      formaPagamento?: string;
      parcelas?: number | null;
      produto?: string;
      unidade?: string;
    }) {
      return registrarVendaLote({ data: { token: tokenSessao(), ...params } });
    },
  },
  assinatura: {
    minha() {
      return minhaAssinatura({ data: { token: tokenSessao() } });
    },
    iniciar(params: { plano: string; email: string; periodo?: "mensal" | "anual" }) {
      return iniciarAssinatura({ data: { token: tokenSessao(), ...params } });
    },
    sincronizar() {
      return sincronizarAssinatura({ data: { token: tokenSessao() } });
    },
    cancelar() {
      return cancelarAssinatura({ data: { token: tokenSessao() } });
    },
  },
  avisosOficiais: {
    souAdmin() {
      return souAdmin({ data: { token: tokenSessao() } });
    },
    paraMim(fazendaId: string) {
      return avisosParaMim({ data: { token: tokenSessao(), fazendaId } });
    },
    listar() {
      return listarAvisosAdmin({ data: { token: tokenSessao() } });
    },
    publicar(params: {
      titulo: string;
      texto: string;
      link?: string | null;
      estados: string[];
      enviarEmail: boolean;
      expiraEm?: string | null;
    }) {
      return publicarAviso({ data: { token: tokenSessao(), ...params } });
    },
    encerrar(id: string) {
      return encerrarAviso({ data: { token: tokenSessao(), id } });
    },
  },
  protocolos: {
    validacoes(fazendaId: string) {
      return listarValidacoes({ data: { token: tokenSessao(), fazendaId } });
    },
    validar(params: {
      fazendaId: string;
      protocoloId: string;
      status: "validado" | "ajustar" | "limpar";
      nota?: string | null;
    }) {
      return validarProtocolo({ data: { token: tokenSessao(), ...params } });
    },
  },
  push: {
    status(endpoint?: string | null, aparelho?: string | null) {
      return statusPush({
        data: { token: tokenSessao(), endpoint: endpoint ?? null, aparelho: aparelho ?? null },
      });
    },
    /** App Android: token do Firebase deste celular. */
    salvarAparelho(aparelho: string) {
      return salvarAparelhoApp({ data: { token: tokenSessao(), aparelho } });
    },
    removerAparelho(aparelho: string) {
      return removerAparelhoApp({ data: { token: tokenSessao(), aparelho } });
    },
    salvar(params: { endpoint: string; p256dh: string; auth: string; userAgent?: string | null }) {
      return salvarAssinaturaPush({ data: { token: tokenSessao(), ...params } });
    },
    remover(endpoint: string) {
      return removerAssinaturaPush({ data: { token: tokenSessao(), endpoint } });
    },
    testar(aparelho?: string | null) {
      return testarPush({ data: { token: tokenSessao(), aparelho: aparelho ?? null } });
    },
  },
  equipe: {
    minhasFazendas() {
      return minhasFazendas({ data: { token: tokenSessao() } });
    },
    listar(fazendaId: string) {
      return listarEquipe({ data: { token: tokenSessao(), fazendaId } });
    },
    convidar(params: { fazendaId: string; email: string; papel: string }) {
      return convidarMembro({ data: { token: tokenSessao(), ...params } });
    },
    reenviarConvite(params: { fazendaId: string; conviteId: string }) {
      return reenviarConvite({ data: { token: tokenSessao(), ...params } });
    },
    cancelarConvite(params: { fazendaId: string; conviteId: string }) {
      return cancelarConvite({ data: { token: tokenSessao(), ...params } });
    },
    /** Sem membroId: a própria pessoa sai da fazenda. */
    remover(params: { fazendaId: string; membroId?: string | null }) {
      return removerMembro({ data: { token: tokenSessao(), ...params } });
    },
    verConvite(conviteToken: string) {
      return verConvite({ data: { conviteToken } });
    },
    aceitarConvite(conviteToken: string) {
      return aceitarConvite({ data: { token: tokenSessao(), conviteToken } });
    },
    relatorioVeterinario(mes: string) {
      return relatorioVeterinario({ data: { token: tokenSessao(), mes } });
    },
  },
  rebanho: {
    /** Avança a categoria (bezerro → novilha → vaca...) pela idade. */
    async atualizarEstagios(params: {
      fazendaId: string;
      animalIds?: string[] | null;
      recalcular?: boolean;
    }) {
      return atualizarEstagios({ data: { token: tokenSessao(), ...params } });
    },
    /** Venda de um animal de qualquer situação, já com a receita no Financeiro. */
    async venderAnimal(params: {
      fazendaId: string;
      animalId: string;
      valorTotal: number;
      data: string;
      comprador?: string | null;
      pago?: boolean;
      formaPagamento?: string;
      parcelas?: number | null;
      pesoKg?: number | null;
    }) {
      return venderAnimal({ data: { token: tokenSessao(), ...params } });
    },
  },
  financeiro: {
    /** Desfaz uma venda: apaga venda + receita e devolve os animais. */
    async estornarVenda(params: { fazendaId: string; vendaId: string }) {
      return estornarVenda({ data: { token: tokenSessao(), ...params } });
    },
    /** Cria a conta e já gera as parcelas dela numa transação só. */
    async criarConta(params: {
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
    }) {
      return criarConta({ data: { token: tokenSessao(), ...params } });
    },
    /** Marca a parcela como paga e recalcula o saldo da conta pai. */
    async marcarParcelaPaga(params: {
      fazendaId: string;
      parcelaId: string;
      pagoEm?: string | null;
      formaPagamento?: string | null;
    }) {
      return marcarParcelaPaga({ data: { token: tokenSessao(), ...params } });
    },
    /** Edita o lançamento; se veio de uma venda, a venda acompanha. */
    async editarLancamento(params: {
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
    }) {
      return editarLancamento({ data: { token: tokenSessao(), ...params } });
    },
    /** Edita a conta; mudar o valor redistribui nas parcelas pendentes. */
    async editarConta(params: {
      fazendaId: string;
      contaId: string;
      descricao: string;
      valorTotal: number;
      dataEmissao: string;
      categoria?: string | null;
      pessoa?: string | null;
      formaPagamento?: string | null;
      observacoes?: string | null;
    }) {
      return editarConta({ data: { token: tokenSessao(), ...params } });
    },
    /** Edita vencimento/valor/pagamento de uma parcela, ou a reabre. */
    async editarParcela(params: {
      fazendaId: string;
      parcelaId: string;
      vencimento?: string | null;
      valor?: number | null;
      pagoEm?: string | null;
      formaPagamento?: string | null;
      reabrir?: boolean;
    }) {
      return editarParcela({ data: { token: tokenSessao(), ...params } });
    },
    /** Cancela a conta e todas as parcelas ainda pendentes dela. */
    async cancelarConta(params: { fazendaId: string; contaId: string }) {
      return cancelarConta({ data: { token: tokenSessao(), ...params } });
    },
  },
};

/** Apaga a conta atual e todos os dados das fazendas em que ela é dona. */
export async function excluirContaAtual() {
  const r = await excluirConta({ data: { token: tokenSessao() } });
  guardarToken(null);
  avisar("SIGNED_OUT");
  return r;
}
