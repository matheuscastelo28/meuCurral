import { createFileRoute, Link } from "@tanstack/react-router";
import { ParcelasCartao } from "@/components/ParcelasCartao";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, CircleCheck, FileText, Pencil, Plus, Trash2, Undo2, Wallet } from "lucide-react";
import { toast } from "sonner";
import { db } from "@/lib/local-db";
import { AppShell } from "@/components/AppShell";
import { ListaEsqueleto } from "@/components/Esqueletos";
import { useDestaqueNovos } from "@/hooks/use-destaque-novos";
import { CampoFiltro, CLASSE_SELECT_FILTRO, PainelFiltros } from "@/components/PainelFiltros";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useFazenda, useLimitePlano } from "@/hooks/use-fazenda";
import { planoMinimoDo } from "@/lib/planos";
import { dataCurta, dataISO, hojeISO, moeda as formatarMoeda } from "@/lib/formato";
import { usePreferencias } from "@/hooks/use-preferencias";
import {
  CATEGORIAS_DESPESA,
  CATEGORIAS_RECEITA,
  rotuloCategoriaFinanceira,
  textoLote,
} from "@/lib/rotulos";
import {
  gerarParcelas,
  statusExibicaoConta,
  statusExibicaoParcela,
  statusUnificadoLancamento,
  type StatusConta,
  type StatusParcela,
} from "@/lib/parcelamento";
import { cn } from "@/lib/utils";
import { Cell, Pie, PieChart } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";

export const Route = createFileRoute("/_authenticated/financeiro")({
  head: () => ({
    meta: [
      { title: "Financeiro — Curral Online" },
      { name: "description", content: "Receitas e despesas da fazenda em um só lugar." },
      { property: "og:title", content: "Financeiro — Curral Online" },
      { property: "og:description", content: "Receitas e despesas da fazenda." },
      { name: "robots", content: "noindex" },
    ],
  }),
  validateSearch: (search: Record<string, unknown>): { conta?: string; novo?: boolean } => {
    const conta = typeof search["conta"] === "string" ? search["conta"] : undefined;
    const novo = search["novo"] === true || search["novo"] === "1" ? true : undefined;
    return { ...(conta ? { conta } : {}), ...(novo ? { novo } : {}) };
  },
  component: Financeiro,
});

const SLOT_CATEGORIA: Record<string, number> = {
  racao: 1,
  sanidade: 2,
  compra: 3,
  mao_de_obra: 4,
  manutencao: 5,
  energia: 6,
  impostos: 7,
  outro: 8,
};

const FORMAS_PAGAMENTO: Record<string, string> = {
  dinheiro: "Dinheiro",
  pix: "Pix",
  cartao: "Cartão",
  boleto: "Boleto",
  transferencia: "Transferência",
};

const TIPO_LABEL: Record<string, string> = { a_receber: "A receber", a_pagar: "A pagar" };

const STATUS_INFO_CONTA: Record<StatusConta, { rotulo: string; classe: string }> = {
  pendente: { rotulo: "Pendente", classe: "bg-warning/15 text-warning" },
  parcial: { rotulo: "Parcial", classe: "bg-warning/15 text-warning" },
  pago: { rotulo: "Pago", classe: "bg-success/15 text-success" },
  atrasado: { rotulo: "Atrasado", classe: "bg-destructive/15 text-destructive" },
  cancelado: { rotulo: "Cancelado", classe: "bg-muted text-muted-foreground" },
};

const STATUS_INFO_PARCELA: Record<StatusParcela, { rotulo: string; classe: string }> = {
  pendente: { rotulo: "Pendente", classe: "bg-warning/15 text-warning" },
  pago: { rotulo: "Pago", classe: "bg-success/15 text-success" },
  atrasado: { rotulo: "Atrasado", classe: "bg-destructive/15 text-destructive" },
  cancelado: { rotulo: "Cancelado", classe: "bg-muted text-muted-foreground" },
};

function StatusBadge({
  status,
  info,
}: {
  status: string;
  info: Record<string, { rotulo: string; classe: string }>;
}) {
  const i = info[status] ?? { rotulo: status, classe: "bg-muted text-muted-foreground" };
  return (
    <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold", i.classe)}>
      {i.rotulo}
    </span>
  );
}

interface ParcelaRow {
  id: string;
  conta_id: string;
  numero: number;
  total_parcelas: number;
  valor: string | number;
  vencimento: string | Date;
  status: string;
  pago_em: string | Date | null;
  forma_pagamento: string | null;
}

interface ContaRow {
  id: string;
  tipo: "a_receber" | "a_pagar";
  descricao: string;
  valor_total: string | number;
  valor_restante: string | number;
  categoria: string | null;
  pessoa: string | null;
  animal_id: string | null;
  forma_pagamento: string | null;
  data_emissao: string | Date;
  observacoes: string | null;
  status: string;
  created_at: string | Date;
}

function Financeiro() {
  const prefs = usePreferencias();
  const moeda = (v: number | null | undefined) => formatarMoeda(v, prefs.moeda);
  const { data: fazenda } = useFazenda();
  const { plano } = useLimitePlano();
  const completo = plano.recursos.financeiroCompleto;
  const queryClient = useQueryClient();
  const hoje = hojeISO();
  const { conta: contaIdNaUrl, novo: novoNaUrl } = Route.useSearch();
  const navigate = Route.useNavigate();

  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [filtroTipo, setFiltroTipo] = useState<"todos" | "despesa" | "receita">("todos");
  const [filtroStatus, setFiltroStatus] = useState<"todos" | StatusConta>("todos");
  const [filtroData, setFiltroData] = useState("");

  const lancamentos = useQuery({
    queryKey: ["financeiro", fazenda?.id],
    enabled: !!fazenda?.id,
    queryFn: async () => {
      const { data, error } = await db
        .from("financeiro_lancamentos")
        .select("*")
        .eq("fazenda_id", fazenda!.id)
        .order("data", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  // Lançamentos que nasceram em outra tela: venda (só sai por estorno) e
  // alimentação do lote (edita-se lá no Confinamento).
  const origens = useQuery({
    queryKey: ["financeiro-origens", fazenda?.id],
    enabled: !!fazenda?.id,
    queryFn: async () => {
      const [vendas, alimentacao] = await Promise.all([
        db
          .from("vendas")
          .select("id, financeiro_id, produto, animal_id, lote, comprador")
          .eq("fazenda_id", fazenda!.id),
        db.from("alimentacao_lote").select("despesa_id").eq("fazenda_id", fazenda!.id),
      ]);
      if (vendas.error) throw vendas.error;
      if (alimentacao.error) throw alimentacao.error;
      const vendaPorLancamento = new Map<
        string,
        {
          id: string;
          produto: string;
          animal_id: string | null;
          lote: string | null;
          comprador: string | null;
        }
      >();
      for (const v of vendas.data ?? []) {
        if (v.financeiro_id) vendaPorLancamento.set(String(v.financeiro_id), v);
      }
      const daAlimentacao = new Set(
        (alimentacao.data ?? [])
          .map((a) => a.despesa_id)
          .filter(Boolean)
          .map(String),
      );
      return { vendaPorLancamento, daAlimentacao };
    },
  });

  function invalidarFinanceiro() {
    for (const chave of [
      "financeiro",
      "financeiro-origens",
      "vendas",
      "animais",
      "animais-contagem",
      "animais-engorda",
      "inicio-resumo",
      "despesas-lote",
      "indices-engorda",
      "pesagens-engorda",
      "derivados-vendas",
      "relatorio",
    ]) {
      queryClient.invalidateQueries({ queryKey: [chave] });
    }
  }

  const [acaoLancamento, setAcaoLancamento] = useState<"estorno" | "exclusao" | "edicao" | null>(
    null,
  );
  const [edDescricao, setEdDescricao] = useState("");
  const [edValor, setEdValor] = useState("");
  const [edData, setEdData] = useState("");
  const [edCategoria, setEdCategoria] = useState("");
  const [edForma, setEdForma] = useState("dinheiro");
  const [edParcelas, setEdParcelas] = useState("1");
  const [edRecebido, setEdRecebido] = useState(true);
  const [edComprador, setEdComprador] = useState("");

  const estornarVenda = useMutation({
    mutationFn: async (vendaId: string) => {
      const { data, error } = await db.financeiro.estornarVenda({
        fazendaId: fazenda!.id,
        vendaId,
      });
      if (error) throw new Error(error.message);
      return data?.animaisDevolvidos ?? 0;
    },
    onSuccess: (devolvidos) => {
      toast.success(
        devolvidos > 0
          ? `Venda estornada. ${devolvidos} ${devolvidos === 1 ? "animal voltou" : "animais voltaram"} para o rebanho.`
          : "Venda estornada.",
      );
      setAcaoLancamento(null);
      setLancamentoDetalhe(null);
      invalidarFinanceiro();
    },
    onError: (e: Error) => toast.error(e.message || "Não conseguimos estornar agora."),
  });

  const salvarEdicao = useMutation({
    mutationFn: async (l: { id: string; tipo: string; venda: boolean; statusOriginal: string }) => {
      if (!edDescricao.trim()) throw new Error("Informe a descrição.");
      if (!(Number(edValor) > 0)) throw new Error("Informe um valor maior que zero.");
      const { error } = await db.financeiro.editarLancamento({
        fazendaId: fazenda!.id,
        id: l.id,
        descricao: edDescricao,
        valor: Number(edValor),
        data: edData,
        categoria: edCategoria || null,
        formaPagamento: edForma,
        parcelas: edForma === "cartao" ? Number(edParcelas) || 1 : null,
        status:
          l.tipo === "receita"
            ? edRecebido
              ? "recebido"
              : "a_receber"
            : l.statusOriginal === "a_pagar"
              ? edRecebido
                ? "confirmado"
                : "a_pagar"
              : null,
        comprador: l.venda ? edComprador : undefined,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Lançamento atualizado.");
      setAcaoLancamento(null);
      invalidarFinanceiro();
    },
    onError: (e: Error) => toast.error(e.message || "Não conseguimos salvar agora."),
  });

  const excluirLancamento = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await db.from("financeiro_lancamentos").delete().eq("id", id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Lançamento excluído.");
      setAcaoLancamento(null);
      setLancamentoDetalhe(null);
      invalidarFinanceiro();
    },
    onError: (e: Error) => toast.error(e.message || "Não conseguimos excluir agora."),
  });

  const marcarRecebido = useMutation({
    mutationFn: async (ids: string[]) => {
      const { error } = await db.leite.marcarRecebido(ids);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Pronto: marcado como pago/recebido.");
      setSelecionados(new Set());
      setLancamentoDetalhe(null);
      queryClient.invalidateQueries({ queryKey: ["financeiro"] });
    },
    onError: () => toast.error("Não conseguimos confirmar o recebimento agora."),
  });

  function alternarSelecao(id: string) {
    setSelecionados((atual) => {
      const novo = new Set(atual);
      if (novo.has(id)) novo.delete(id);
      else novo.add(id);
      return novo;
    });
  }

  // ---------------------------------------------------------------------
  // Contas a receber/a pagar (com parcelas)
  // ---------------------------------------------------------------------

  const contas = useQuery({
    queryKey: ["contas", fazenda?.id],
    enabled: !!fazenda?.id,
    queryFn: async () => {
      const { data, error } = await db
        .from("contas")
        .select("*")
        .eq("fazenda_id", fazenda!.id)
        .order("data_emissao", { ascending: false });
      if (error) throw error;
      return (data ?? []) as ContaRow[];
    },
  });

  const parcelasConta = useQuery({
    queryKey: ["parcelas", fazenda?.id],
    enabled: !!fazenda?.id,
    queryFn: async () => {
      const { data, error } = await db
        .from("parcelas")
        .select("*")
        .eq("fazenda_id", fazenda!.id)
        .order("vencimento", { ascending: true });
      if (error) throw error;
      return (data ?? []) as ParcelaRow[];
    },
  });

  const parcelasPorConta = useMemo(() => {
    const mapa = new Map<string, ParcelaRow[]>();
    for (const p of parcelasConta.data ?? []) {
      const lista = mapa.get(p.conta_id) ?? [];
      lista.push(p);
      mapa.set(p.conta_id, lista);
    }
    for (const lista of mapa.values()) lista.sort((a, b) => a.numero - b.numero);
    return mapa;
  }, [parcelasConta.data]);

  const contasComDados = useMemo(() => {
    return (contas.data ?? []).map((c) => {
      const parcelasDaConta = parcelasPorConta.get(c.id) ?? [];
      const statusExibido = statusExibicaoConta(c, parcelasDaConta);
      const proximaPendente = parcelasDaConta
        .filter((p) => p.status === "pendente")
        .sort((a, b) => dataISO(a.vencimento).localeCompare(dataISO(b.vencimento)))[0];
      return { ...c, parcelas: parcelasDaConta, statusExibido, proximaPendente };
    });
  }, [contas.data, parcelasPorConta]);

  // Lançamentos simples e contas (com suas parcelas) entram na mesma lista,
  // em esquema de pilha: o que foi lançado por último aparece no topo,
  // mesmo que dois itens tenham a mesma data — por isso a ordenação usa
  // created_at (o instante real do registro), não a data escolhida no
  // formulário. Cada linha se comporta do jeito do seu tipo (lançamento
  // ganha a caixinha de seleção legada pra "marcar como recebido"; conta
  // ganha o badge de parcelas), mas as duas têm "Ver detalhes" e o mesmo
  // badge de status.
  const linhasFinanceiras = useMemo(() => {
    const doLancamentos = (lancamentos.data ?? []).map((l) => ({
      kind: "lancamento" as const,
      dataOrdenacao: dataISO(l.data),
      criadoEm: String(l.created_at ?? l.data),
      tipoBucket: (l.tipo === "receita" ? "receita" : "despesa") as "receita" | "despesa",
      statusUnificado: statusUnificadoLancamento(l, hoje),
      lancamento: l,
    }));
    const doContas = contasComDados.map((c) => ({
      kind: "conta" as const,
      dataOrdenacao: dataISO(c.data_emissao),
      criadoEm: String(c.created_at ?? c.data_emissao),
      tipoBucket: (c.tipo === "a_receber" ? "receita" : "despesa") as "receita" | "despesa",
      statusUnificado: c.statusExibido,
      conta: c,
    }));
    return [...doLancamentos, ...doContas].sort((a, b) => b.criadoEm.localeCompare(a.criadoEm));
  }, [lancamentos.data, contasComDados, hoje]);

  const linhasNovas = useDestaqueNovos(
    lancamentos.isPending
      ? undefined
      : linhasFinanceiras.map((l) =>
          l.kind === "lancamento" ? `l-${l.lancamento.id}` : `c-${l.conta.id}`,
        ),
    fazenda?.id,
  );

  const filtroAtivo = filtroTipo !== "todos" || filtroStatus !== "todos" || filtroData !== "";
  const linhasFiltradas = linhasFinanceiras.filter(
    (linha) =>
      (filtroTipo === "todos" || linha.tipoBucket === filtroTipo) &&
      (filtroStatus === "todos" || linha.statusUnificado === filtroStatus) &&
      (!filtroData || linha.dataOrdenacao === filtroData),
  );

  // ---------------------------------------------------------------------
  // Cards de resumo — uma linha só, somando lançamento simples e conta sem
  // contar o mesmo dinheiro duas vezes: "recebido"/"despesas" olham pra
  // parte já efetivada (lançamento confirmado + valor_total - valor_restante
  // de cada conta); "a receber"/"a pagar" olham só pro saldo ainda pendente.
  // ---------------------------------------------------------------------

  const recebidoUnificado =
    (lancamentos.data ?? [])
      .filter((l) => l.tipo === "receita" && l.status === "recebido")
      .reduce((s, l) => s + Number(l.valor), 0) +
    contasComDados
      .filter((c) => c.tipo === "a_receber")
      .reduce((s, c) => s + (Number(c.valor_total) - Number(c.valor_restante)), 0);

  // Despesa "a pagar" (dias futuros da rotina de alimentação) ainda não saiu do caixa.
  const despesasUnificado =
    (lancamentos.data ?? [])
      .filter((l) => l.tipo === "despesa" && l.status !== "a_pagar")
      .reduce((s, l) => s + Number(l.valor), 0) +
    contasComDados
      .filter((c) => c.tipo === "a_pagar")
      .reduce((s, c) => s + (Number(c.valor_total) - Number(c.valor_restante)), 0);

  const aReceberContas = contasComDados
    .filter(
      (c) =>
        c.tipo === "a_receber" && c.statusExibido !== "cancelado" && c.statusExibido !== "pago",
    )
    .reduce((s, c) => s + Number(c.valor_restante), 0);
  const aPagarContas = contasComDados
    .filter(
      (c) => c.tipo === "a_pagar" && c.statusExibido !== "cancelado" && c.statusExibido !== "pago",
    )
    .reduce((s, c) => s + Number(c.valor_restante), 0);
  const aPagarUnificado =
    (lancamentos.data ?? [])
      .filter((l) => l.tipo === "despesa" && l.status === "a_pagar")
      .reduce((s, l) => s + Number(l.valor), 0) + aPagarContas;
  const aReceberUnificado =
    (lancamentos.data ?? [])
      .filter((l) => l.tipo === "receita" && l.status === "a_receber")
      .reduce((s, l) => s + Number(l.valor), 0) + aReceberContas;

  const saldoRealizadoUnificado = recebidoUnificado - despesasUnificado;

  // Pra onde vai o dinheiro: despesa paga (lançamento + parte paga das
  // contas) agrupada por categoria.
  const despesasPorCategoria = useMemo(() => {
    const mapa = new Map<string, number>();
    for (const l of lancamentos.data ?? []) {
      if (l.tipo !== "despesa" || l.status === "a_pagar") continue;
      const chave = l.categoria || "";
      mapa.set(chave, (mapa.get(chave) ?? 0) + Number(l.valor));
    }
    for (const c of contasComDados) {
      if (c.tipo !== "a_pagar") continue;
      const pago = Number(c.valor_total) - Number(c.valor_restante);
      if (pago <= 0) continue;
      const chave = c.categoria || "";
      mapa.set(chave, (mapa.get(chave) ?? 0) + pago);
    }
    // Cor presa à categoria (não à posição): filtrar ou mudar valores nunca
    // troca a cor de uma categoria. "Outro", sem categoria e qualquer
    // categoria antiga caem juntos no último slot.
    const agrupado = new Map<string, number>();
    for (const [cat, valor] of mapa) {
      const chave = SLOT_CATEGORIA[cat] ? cat : "outro";
      agrupado.set(chave, (agrupado.get(chave) ?? 0) + valor);
    }
    return Array.from(agrupado.entries())
      .map(([cat, valor]) => ({
        cat,
        valor,
        rotulo: cat === "outro" ? "Outros / sem categoria" : rotuloCategoriaFinanceira(cat),
        cor: `var(--serie-${SLOT_CATEGORIA[cat]})`,
      }))
      .filter((x) => x.valor > 0)
      .sort((a, b) => b.valor - a.valor);
  }, [lancamentos.data, contasComDados]);

  const emAtrasoLancamentos = (lancamentos.data ?? [])
    .filter(
      (l) =>
        ((l.tipo === "receita" && l.status === "a_receber") ||
          (l.tipo === "despesa" && l.status === "a_pagar")) &&
        dataISO(l.data) < hoje,
    )
    .reduce((s, l) => s + Number(l.valor), 0);
  const emAtrasoContas = (parcelasConta.data ?? [])
    .filter((p) => statusExibicaoParcela(p) === "atrasado")
    .reduce((s, p) => s + Number(p.valor), 0);
  const emAtrasoUnificado = emAtrasoContas + emAtrasoLancamentos;

  // ---------------------------------------------------------------------
  // Formulário único de lançamento — um lançamento simples (já aconteceu,
  // sem parcelas reais) vira uma linha em financeiro_lancamentos; qualquer
  // coisa pendente ou parcelada vira uma conta (1 parcela quando à vista
  // mas ainda não recebida/paga).
  // ---------------------------------------------------------------------

  const [formAberto, setFormAberto] = useState(false);
  const [tipo, setTipo] = useState<"despesa" | "receita">("despesa");
  const [descricao, setDescricao] = useState("");
  const [valor, setValor] = useState("");
  const [data, setData] = useState(hoje);
  const [formaPagamento, setFormaPagamento] = useState("dinheiro");
  const [jaAconteceu, setJaAconteceu] = useState(true);
  const [pessoa, setPessoa] = useState("");
  const [parcelado, setParcelado] = useState(false);
  const [numParcelas, setNumParcelas] = useState("2");
  // Pago no cartão: parcelas no padrão de todo o sistema (1x, 2x… de R$).
  const [parcelasCartao, setParcelasCartao] = useState("1");
  const [primeiroVencimento, setPrimeiroVencimento] = useState(hoje);
  const [intervaloDias, setIntervaloDias] = useState("30");
  const [categoria, setCategoria] = useState("");
  const [loteLanc, setLoteLanc] = useState("");

  // Lote de destino de uma despesa — mesmo texto livre de animais.lote.
  // Assim uma ração comprada aqui já entra no custo do lote no Confinamento.
  const lotesExistentes = useQuery({
    queryKey: ["lotes-existentes", fazenda?.id],
    enabled: !!fazenda?.id,
    queryFn: async () => {
      const { data, error } = await db
        .from("animais")
        .select("lote, status")
        .eq("fazenda_id", fazenda!.id);
      if (error) throw error;
      const nomes = new Set<string>();
      for (const a of data ?? []) {
        const nome = String(a.lote ?? "").trim();
        if (nome && a.status !== "vendido" && a.status !== "morto") nomes.add(nome);
      }
      return Array.from(nomes).sort((x, y) => x.localeCompare(y, "pt-BR"));
    },
  });

  function limparForm() {
    setDescricao("");
    setValor("");
    setData(hoje);
    setFormaPagamento("dinheiro");
    setJaAconteceu(true);
    setPessoa("");
    setParcelado(false);
    setNumParcelas("2");
    setParcelasCartao("1");
    setPrimeiroVencimento(hoje);
    setIntervaloDias("30");
    setCategoria("");
    setLoteLanc("");
  }

  // Já pago no cartão: um lançamento só, com as parcelas do cartão (não vira conta).
  const cartaoPago = formaPagamento === "cartao" && jaAconteceu;
  const vaiVirarConta = (parcelado && !cartaoPago) || !jaAconteceu;

  const previewParcelas = useMemo(() => {
    if (!vaiVirarConta) return [];
    const valorNum = Number(valor);
    if (!Number.isFinite(valorNum) || valorNum <= 0) return [];
    const n = parcelado ? Math.max(1, Math.floor(Number(numParcelas) || 1)) : 1;
    const primeiraData = parcelado ? primeiroVencimento : data;
    if (!primeiraData) return [];
    const intervalo = parcelado ? Math.max(1, Math.floor(Number(intervaloDias) || 30)) : 0;
    return gerarParcelas(valorNum, n, primeiraData, intervalo);
  }, [vaiVirarConta, valor, parcelado, numParcelas, primeiroVencimento, intervaloDias, data]);

  const salvar = useMutation({
    mutationFn: async () => {
      const valorNum = Number(valor);
      if (vaiVirarConta) {
        const { error } = await db.financeiro.criarConta({
          fazendaId: fazenda!.id,
          tipo: tipo === "receita" ? "a_receber" : "a_pagar",
          descricao: descricao.trim(),
          valorTotal: valorNum,
          dataEmissao: data,
          categoria: categoria || null,
          pessoa: pessoa.trim() || null,
          formaPagamento: formaPagamento || null,
          observacoes: null,
          parcelamento: parcelado
            ? {
                numParcelas: Math.max(1, Math.floor(Number(numParcelas) || 1)),
                primeiroVencimento,
                intervaloDias: Math.max(1, Math.floor(Number(intervaloDias) || 30)),
              }
            : null,
        });
        if (error) throw new Error(error.message);
      } else {
        const { error } = await db.from("financeiro_lancamentos").insert({
          fazenda_id: fazenda!.id,
          tipo,
          descricao: descricao.trim(),
          valor: valorNum,
          data,
          forma_pagamento: formaPagamento,
          parcelas: cartaoPago ? Number(parcelasCartao) || 1 : null,
          categoria: categoria || null,
          lote: tipo === "despesa" && loteLanc ? loteLanc : null,
          ...(tipo === "receita" ? { status: "recebido" } : {}),
        } as never);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success(vaiVirarConta ? "Conta criada." : "Lançamento registrado.");
      limparForm();
      setFormAberto(false);
      queryClient.invalidateQueries({ queryKey: ["financeiro"] });
      queryClient.invalidateQueries({ queryKey: ["contas"] });
      queryClient.invalidateQueries({ queryKey: ["parcelas"] });
      queryClient.invalidateQueries({ queryKey: ["inicio-resumo"] });
      queryClient.invalidateQueries({ queryKey: ["despesas-lote"] });
    },
    onError: (erro) =>
      toast.error(erro instanceof Error ? erro.message : "Não conseguimos salvar agora."),
  });

  // ----- Detalhe / pagamento / cancelamento de conta -----
  const [contaDetalhe, setContaDetalhe] = useState<string | null>(null);
  const [pagandoParcela, setPagandoParcela] = useState<ParcelaRow | null>(null);
  const [pagoEm, setPagoEm] = useState(hoje);
  const [formaPagamentoBaixa, setFormaPagamentoBaixa] = useState("dinheiro");
  const [cancelando, setCancelando] = useState<string | null>(null);

  // Permite abrir o detalhe de uma conta direto de outra tela (ex: "Ver em
  // Financeiro" na Agenda) navegando para /financeiro?conta=<id>.
  useEffect(() => {
    if (!contaIdNaUrl || !contas.data) return;
    const alvo = contas.data.find((c) => c.id === contaIdNaUrl);
    if (alvo) setContaDetalhe(alvo.id);
    navigate({ search: {}, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contaIdNaUrl, contas.data]);

  // Permite abrir o formulário de novo lançamento direto de outra tela (ex:
  // "Novo lançamento" no Início) navegando para /financeiro?novo=1.
  useEffect(() => {
    if (!novoNaUrl) return;
    setFormAberto(true);
    navigate({ search: {}, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [novoNaUrl]);

  const marcarPagaMutation = useMutation({
    mutationFn: async () => {
      const { error } = await db.financeiro.marcarParcelaPaga({
        fazendaId: fazenda!.id,
        parcelaId: pagandoParcela!.id,
        pagoEm,
        formaPagamento: formaPagamentoBaixa,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Parcela marcada como paga.");
      setPagandoParcela(null);
      queryClient.invalidateQueries({ queryKey: ["contas"] });
      queryClient.invalidateQueries({ queryKey: ["parcelas"] });
    },
    onError: (erro) =>
      toast.error(erro instanceof Error ? erro.message : "Não conseguimos confirmar o pagamento."),
  });

  const cancelarContaMutation = useMutation({
    mutationFn: async (contaId: string) => {
      const { error } = await db.financeiro.cancelarConta({ fazendaId: fazenda!.id, contaId });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Conta cancelada.");
      setCancelando(null);
      queryClient.invalidateQueries({ queryKey: ["contas"] });
      queryClient.invalidateQueries({ queryKey: ["parcelas"] });
    },
    onError: (erro) =>
      toast.error(erro instanceof Error ? erro.message : "Não conseguimos cancelar a conta."),
  });

  const contaSelecionada = contasComDados.find((c) => c.id === contaDetalhe) ?? null;

  // ----- Edição de conta e de parcela -----
  const [editandoConta, setEditandoConta] = useState(false);
  const [ecDescricao, setEcDescricao] = useState("");
  const [ecValor, setEcValor] = useState("");
  const [ecData, setEcData] = useState("");
  const [ecPessoa, setEcPessoa] = useState("");
  const [ecCategoria, setEcCategoria] = useState("");
  const [ecForma, setEcForma] = useState("dinheiro");
  const [ecObs, setEcObs] = useState("");
  const [editandoParcela, setEditandoParcela] = useState<ParcelaRow | null>(null);
  const [epVencimento, setEpVencimento] = useState("");
  const [epValor, setEpValor] = useState("");
  const [epPagoEm, setEpPagoEm] = useState("");
  const [epForma, setEpForma] = useState("dinheiro");

  function invalidarContas() {
    queryClient.invalidateQueries({ queryKey: ["contas"] });
    queryClient.invalidateQueries({ queryKey: ["parcelas"] });
    queryClient.invalidateQueries({ queryKey: ["inicio-resumo"] });
    queryClient.invalidateQueries({ queryKey: ["relatorio"] });
  }

  const salvarConta = useMutation({
    mutationFn: async (contaId: string) => {
      const { error } = await db.financeiro.editarConta({
        fazendaId: fazenda!.id,
        contaId,
        descricao: ecDescricao,
        valorTotal: Number(ecValor),
        dataEmissao: ecData,
        categoria: ecCategoria || null,
        pessoa: ecPessoa,
        formaPagamento: ecForma,
        observacoes: ecObs,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Conta atualizada.");
      setEditandoConta(false);
      invalidarContas();
    },
    onError: (e: Error) => toast.error(e.message || "Não conseguimos salvar a conta."),
  });

  const salvarParcela = useMutation({
    mutationFn: async (reabrir: boolean) => {
      const p = editandoParcela!;
      const paga = p.status === "pago";
      const { error } = await db.financeiro.editarParcela({
        fazendaId: fazenda!.id,
        parcelaId: p.id,
        reabrir,
        vencimento: paga ? null : epVencimento,
        valor: paga ? null : Number(epValor),
        pagoEm: paga ? epPagoEm : null,
        formaPagamento: epForma,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, reabrir) => {
      toast.success(reabrir ? "Parcela reaberta." : "Parcela atualizada.");
      setEditandoParcela(null);
      invalidarContas();
    },
    onError: (e: Error) => toast.error(e.message || "Não conseguimos salvar a parcela."),
  });

  // ----- Detalhe de lançamento simples (mesma funcionalidade de conta) -----
  const [lancamentoDetalhe, setLancamentoDetalhe] = useState<string | null>(null);
  const lancamentoSelecionado =
    (lancamentos.data ?? []).find((l) => l.id === lancamentoDetalhe) ?? null;

  return (
    <AppShell
      titulo="Financeiro"
      acao={
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link to="/relatorios">
              <FileText className="size-4" aria-hidden="true" />
              Relatório PDF
            </Link>
          </Button>
          <Button onClick={() => setFormAberto(true)}>
            <Plus className="size-4" aria-hidden="true" />
            Novo lançamento
          </Button>
        </div>
      }
    >
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Resumo rotulo="Recebido" valor={moeda(recebidoUnificado)} classe="text-success" />
        <Resumo rotulo="A receber" valor={moeda(aReceberUnificado)} classe="text-warning" />
        <Resumo rotulo="Despesas" valor={moeda(despesasUnificado)} classe="text-destructive" />
        <Resumo rotulo="A pagar" valor={moeda(aPagarUnificado)} classe="text-warning" />
        <Resumo rotulo="Saldo realizado" valor={moeda(saldoRealizadoUnificado)} classe="" />
        <Resumo rotulo="Em atraso" valor={moeda(emAtrasoUnificado)} classe="text-destructive" />
      </div>

      {despesasPorCategoria.length > 0 ? (
        <div className="mb-5 grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <section className="rounded-xl border border-border bg-card p-4">
            <h2 className="text-base font-semibold">Para onde foi o dinheiro</h2>
            <ul className="mt-3 space-y-2.5">
              {despesasPorCategoria.map(({ cat, valor, rotulo, cor }) => (
                <li key={cat}>
                  <div className="flex justify-between gap-3 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="size-2.5 shrink-0 rounded-full"
                        style={{ background: cor }}
                      />
                      <span className="truncate" title={rotulo}>
                        {rotulo}
                      </span>
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums">
                      {moeda(valor)}
                      <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                        {despesasUnificado > 0 ? Math.round((valor / despesasUnificado) * 100) : 0}%
                      </span>
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full"
                      style={{
                        background: cor,
                        width: `${despesasUnificado > 0 ? (valor / despesasUnificado) * 100 : 0}%`,
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section className="flex flex-col rounded-xl border border-border bg-card p-4">
            <h2 className="text-base font-semibold">Despesas por categoria</h2>
            <div className="relative mx-auto mt-2 w-full max-w-[260px] flex-1">
              <ChartContainer
                config={Object.fromEntries(
                  despesasPorCategoria.map((d) => [d.cat, { label: d.rotulo, color: d.cor }]),
                )}
                className="aspect-square w-full"
              >
                <PieChart>
                  <ChartTooltip
                    content={
                      <ChartTooltipContent
                        nameKey="cat"
                        hideLabel
                        formatter={(valor, _nome, item) => (
                          <span className="flex w-full items-center justify-between gap-3">
                            <span className="flex items-center gap-1.5">
                              <span
                                className="size-2 rounded-full"
                                style={{ background: item.payload.cor }}
                              />
                              {item.payload.rotulo}
                            </span>
                            <span className="font-semibold tabular-nums">
                              {moeda(Number(valor))}
                            </span>
                          </span>
                        )}
                      />
                    }
                  />
                  <Pie
                    data={despesasPorCategoria}
                    dataKey="valor"
                    nameKey="cat"
                    innerRadius="62%"
                    outerRadius="95%"
                    stroke="var(--card)"
                    strokeWidth={2}
                    isAnimationActive={false}
                  >
                    {despesasPorCategoria.map((d) => (
                      <Cell key={d.cat} fill={d.cor} />
                    ))}
                  </Pie>
                </PieChart>
              </ChartContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-xs text-muted-foreground">Total pago</span>
                <span className="font-display text-lg font-extrabold tabular-nums">
                  {moeda(despesasUnificado)}
                </span>
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {selecionados.size > 0 ? (
        <div className="mb-3 flex items-center justify-between rounded-xl border border-border bg-accent/40 px-4 py-2.5 text-sm">
          <span>{selecionados.size} selecionado(s)</span>
          <Button
            type="button"
            size="sm"
            disabled={marcarRecebido.isPending}
            onClick={() => marcarRecebido.mutate(Array.from(selecionados))}
          >
            <CircleCheck className="size-4" aria-hidden="true" />
            Dar baixa (pago/recebido)
          </Button>
        </div>
      ) : null}

      <Dialog
        open={formAberto}
        onOpenChange={(v) => {
          setFormAberto(v);
          if (!v) limparForm();
        }}
      >
        <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto rounded-xl">
          <DialogHeader>
            <DialogTitle>Novo lançamento</DialogTitle>
            <DialogDescription>
              Registre uma despesa ou receita da fazenda — à vista ou parcelada.
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              salvar.mutate();
            }}
          >
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-[140px] flex-1 space-y-1.5">
                <Label htmlFor="tipo-lanc">Tipo</Label>
                <select
                  id="tipo-lanc"
                  value={tipo}
                  onChange={(e) => {
                    setTipo(e.target.value as "despesa" | "receita");
                    setCategoria("");
                    setLoteLanc("");
                  }}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="despesa">Despesa</option>
                  <option value="receita">Receita</option>
                </select>
              </div>
              <div className="min-w-[220px] flex-[2] space-y-1.5">
                <Label htmlFor="descricao">Descrição</Label>
                <Input
                  id="descricao"
                  value={descricao}
                  onChange={(e) => setDescricao(e.target.value)}
                  placeholder="Ex: Compra de ração"
                  required
                />
              </div>
              <div className="min-w-[140px] flex-1 space-y-1.5">
                <Label htmlFor="valor">{parcelado ? "Valor total (R$)" : "Valor (R$)"}</Label>
                <Input
                  id="valor"
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={valor}
                  onChange={(e) => setValor(e.target.value)}
                  required
                />
              </div>
              <div className="min-w-[160px] flex-1 space-y-1.5">
                <Label htmlFor="data-lanc">Data</Label>
                <Input
                  id="data-lanc"
                  type="date"
                  value={data}
                  onChange={(e) => setData(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-start gap-3">
              <div className="min-w-[200px] flex-1 space-y-1.5">
                <Label htmlFor="categoria-lanc">Categoria</Label>
                <select
                  id="categoria-lanc"
                  value={categoria}
                  onChange={(e) => setCategoria(e.target.value)}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="">Sem categoria</option>
                  {(tipo === "despesa" ? CATEGORIAS_DESPESA : CATEGORIAS_RECEITA).map((c) => (
                    <option key={c.valor} value={c.valor}>
                      {c.rotulo}
                    </option>
                  ))}
                </select>
              </div>
              {tipo === "despesa" && !vaiVirarConta && (lotesExistentes.data?.length ?? 0) > 0 ? (
                <div className="min-w-[200px] flex-1 space-y-1.5">
                  <Label htmlFor="lote-lanc">Lote (opcional)</Label>
                  <select
                    id="lote-lanc"
                    value={loteLanc}
                    onChange={(e) => setLoteLanc(e.target.value)}
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  >
                    <option value="">Nenhum lote</option>
                    {lotesExistentes.data?.map((l) => (
                      <option key={l} value={l}>
                        {l}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-muted-foreground">
                    Entra no custo desse lote no Confinamento.
                  </p>
                </div>
              ) : null}
            </div>

            <div className="mt-3 flex flex-wrap items-start gap-3">
              {!parcelado ? (
                <div className="min-w-[200px] flex-1 space-y-1.5">
                  <Label>Situação</Label>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={jaAconteceu ? "default" : "outline"}
                      onClick={() => setJaAconteceu(true)}
                    >
                      {tipo === "receita" ? "Recebido" : "Pago"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={jaAconteceu ? "outline" : "default"}
                      disabled={!completo}
                      onClick={() => setJaAconteceu(false)}
                    >
                      {tipo === "receita" ? "A receber" : "A pagar"}
                    </Button>
                  </div>
                </div>
              ) : null}
              <div className="min-w-[160px] flex-1 space-y-1.5">
                <Label htmlFor="forma-pagamento">Forma de pagamento</Label>
                <select
                  id="forma-pagamento"
                  value={formaPagamento}
                  onChange={(e) => setFormaPagamento(e.target.value)}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  {Object.entries(FORMAS_PAGAMENTO).map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              {cartaoPago ? (
                <ParcelasCartao
                  id="parcelas-cartao"
                  total={Number(valor)}
                  value={parcelasCartao}
                  onChange={setParcelasCartao}
                  className="min-w-[160px] flex-1"
                />
              ) : null}
              <div className="min-w-[200px] flex-1 space-y-1.5">
                <Label htmlFor="pessoa-lanc">
                  {tipo === "receita" ? "Comprador (opcional)" : "Fornecedor (opcional)"}
                </Label>
                <Input
                  id="pessoa-lanc"
                  value={pessoa}
                  onChange={(e) => setPessoa(e.target.value)}
                  placeholder={tipo === "receita" ? "Quem comprou" : "Quem vendeu"}
                />
              </div>
            </div>

            <div className={cn("mt-4 border-t border-border pt-4", cartaoPago && "hidden")}>
              <Label>Pagamento</Label>
              <div className="mt-1.5 flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={!parcelado ? "default" : "outline"}
                  onClick={() => setParcelado(false)}
                >
                  À vista
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={parcelado ? "default" : "outline"}
                  disabled={!completo}
                  onClick={() => setParcelado(true)}
                >
                  Parcelado
                </Button>
              </div>
              {!completo ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  Contas a pagar e a receber e parcelamento fazem parte do plano{" "}
                  {planoMinimoDo("financeiroCompleto").nome}.
                </p>
              ) : null}

              {parcelado ? (
                <div className="mt-3 flex flex-wrap items-start gap-3">
                  <div className="min-w-[120px] space-y-1.5">
                    <Label htmlFor="num-parcelas">Número de parcelas</Label>
                    <Input
                      id="num-parcelas"
                      type="number"
                      min="1"
                      step="1"
                      value={numParcelas}
                      onChange={(e) => setNumParcelas(e.target.value)}
                    />
                  </div>
                  <div className="min-w-[160px] flex-1 space-y-1.5">
                    <Label htmlFor="primeiro-venc">Primeiro vencimento</Label>
                    <Input
                      id="primeiro-venc"
                      type="date"
                      value={primeiroVencimento}
                      onChange={(e) => setPrimeiroVencimento(e.target.value)}
                      required
                    />
                  </div>
                  <div className="min-w-[140px] space-y-1.5">
                    <Label htmlFor="intervalo-dias">Intervalo (dias)</Label>
                    <Input
                      id="intervalo-dias"
                      type="number"
                      min="1"
                      step="1"
                      value={intervaloDias}
                      onChange={(e) => setIntervaloDias(e.target.value)}
                    />
                  </div>
                </div>
              ) : null}

              {previewParcelas.length > 0 ? (
                <div className="mt-3 rounded-lg border border-dashed border-border p-3">
                  <p className="text-xs font-semibold text-muted-foreground">
                    {previewParcelas.length === 1
                      ? "Vencimento"
                      : `${previewParcelas.length} parcelas geradas`}
                  </p>
                  <ul className="mt-2 space-y-1 text-sm">
                    {previewParcelas.map((p) => (
                      <li key={p.numero} className="flex items-center justify-between">
                        <span className="text-muted-foreground">
                          {p.numero}/{p.totalParcelas} · {dataCurta(p.vencimento)}
                        </span>
                        <span className="font-medium">{moeda(p.valor)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>

            <DialogFooter className="mt-5 flex-row justify-end gap-2 sm:space-x-0">
              <Button
                type="button"
                variant="outline"
                className="flex-1 sm:flex-initial"
                onClick={() => setFormAberto(false)}
              >
                Cancelar
              </Button>
              <Button type="submit" className="flex-1 sm:flex-initial" disabled={salvar.isPending}>
                <Plus className="size-4" aria-hidden="true" />
                Lançar
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {lancamentos.isPending ? (
        <ListaEsqueleto linhas={6} />
      ) : linhasFinanceiras.length === 0 ? (
        <EmptyState
          icon={Wallet}
          titulo="Nenhum lançamento"
          descricao="Registre a primeira despesa ou receita pra acompanhar o resultado da fazenda."
        />
      ) : (
        <div className="rounded-xl border border-border bg-card motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-300">
          <PainelFiltros
            className="border-b border-border p-4"
            titulo={<h2 className="text-base font-semibold">Lançamentos</h2>}
            ativos={
              (filtroTipo !== "todos" ? 1 : 0) +
              (filtroStatus !== "todos" ? 1 : 0) +
              (filtroData ? 1 : 0)
            }
            onLimpar={() => {
              setFiltroTipo("todos");
              setFiltroStatus("todos");
              setFiltroData("");
            }}
          >
            <CampoFiltro rotulo="Tipo">
              <select
                value={filtroTipo}
                onChange={(e) => setFiltroTipo(e.target.value as typeof filtroTipo)}
                className={CLASSE_SELECT_FILTRO}
              >
                <option value="todos">Todos</option>
                <option value="despesa">Despesa</option>
                <option value="receita">Receita</option>
              </select>
            </CampoFiltro>
            <CampoFiltro rotulo="Status">
              <select
                value={filtroStatus}
                onChange={(e) => setFiltroStatus(e.target.value as typeof filtroStatus)}
                className={CLASSE_SELECT_FILTRO}
              >
                <option value="todos">Todos</option>
                <option value="pendente">Pendente</option>
                <option value="parcial">Parcial</option>
                <option value="pago">Pago</option>
                <option value="atrasado">Atrasado</option>
                <option value="cancelado">Cancelado</option>
              </select>
            </CampoFiltro>
            <CampoFiltro rotulo="Data">
              <Input
                type="date"
                value={filtroData}
                onChange={(e) => setFiltroData(e.target.value)}
              />
            </CampoFiltro>
          </PainelFiltros>

          {linhasFiltradas.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">
              Nenhum lançamento encontrado com esse filtro.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {linhasFiltradas.map((linha) =>
                linha.kind === "lancamento" ? (
                  <li
                    key={`l-${linha.lancamento.id}`}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-3 p-4",
                      linhasNovas.has(`l-${linha.lancamento.id}`) && "destaque-novo",
                    )}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      {linha.lancamento.status === "a_receber" ||
                      linha.lancamento.status === "a_pagar" ? (
                        <input
                          type="checkbox"
                          checked={selecionados.has(linha.lancamento.id)}
                          onChange={() => alternarSelecao(linha.lancamento.id)}
                          aria-label={`Selecionar ${linha.lancamento.descricao}`}
                          className="size-4 shrink-0 accent-[var(--primary)]"
                        />
                      ) : null}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{linha.lancamento.descricao}</span>
                          <StatusBadge status={linha.statusUnificado} info={STATUS_INFO_CONTA} />
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {dataCurta(linha.lancamento.data)} ·{" "}
                          {FORMAS_PAGAMENTO[linha.lancamento.forma_pagamento] ??
                            linha.lancamento.forma_pagamento}
                          {linha.lancamento.forma_pagamento === "cartao" &&
                          linha.lancamento.parcelas &&
                          linha.lancamento.parcelas > 1
                            ? ` em ${linha.lancamento.parcelas}x`
                            : ""}
                          {linha.lancamento.categoria
                            ? ` · ${rotuloCategoriaFinanceira(linha.lancamento.categoria)}`
                            : ""}
                          {linha.lancamento.lote ? ` · ${textoLote(linha.lancamento.lote)}` : ""}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span
                        className={cn(
                          "font-semibold",
                          linha.lancamento.tipo === "receita" ? "text-success" : "text-destructive",
                        )}
                      >
                        {linha.lancamento.tipo === "receita" ? "+" : "−"}{" "}
                        {moeda(Number(linha.lancamento.valor))}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setLancamentoDetalhe(linha.lancamento.id)}
                      >
                        Ver detalhes
                      </Button>
                    </div>
                  </li>
                ) : (
                  <li
                    key={`c-${linha.conta.id}`}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-3 p-4",
                      linhasNovas.has(`c-${linha.conta.id}`) && "destaque-novo",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{linha.conta.descricao}</span>
                        <StatusBadge status={linha.conta.statusExibido} info={STATUS_INFO_CONTA} />
                        <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-muted-foreground">
                          {TIPO_LABEL[linha.conta.tipo]} · {linha.conta.parcelas.length}x
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {linha.conta.pessoa ? `${linha.conta.pessoa} · ` : ""}
                        {dataCurta(linha.conta.data_emissao)}
                        {linha.conta.proximaPendente
                          ? ` · próximo venc. ${dataCurta(linha.conta.proximaPendente.vencimento)}`
                          : ""}
                      </p>
                    </div>
                    <div className="text-right">
                      <p
                        className={cn(
                          "font-semibold",
                          linha.conta.tipo === "a_receber" ? "text-success" : "text-destructive",
                        )}
                      >
                        {moeda(Number(linha.conta.valor_total))}
                      </p>
                      {Number(linha.conta.valor_restante) !== Number(linha.conta.valor_total) &&
                      linha.conta.statusExibido !== "cancelado" &&
                      linha.conta.statusExibido !== "pago" ? (
                        <p className="text-xs text-muted-foreground">
                          restam {moeda(Number(linha.conta.valor_restante))}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setContaDetalhe(linha.conta.id)}
                    >
                      Ver detalhes
                    </Button>
                  </li>
                ),
              )}
            </ul>
          )}
        </div>
      )}

      {/* ----- Dialog: detalhe do lançamento simples ----- */}
      <Dialog
        open={!!lancamentoSelecionado}
        onOpenChange={(v) => {
          if (!v) {
            setLancamentoDetalhe(null);
            setAcaoLancamento(null);
          }
        }}
      >
        <DialogContent>
          {lancamentoSelecionado ? (
            <>
              <DialogHeader>
                <DialogTitle>{lancamentoSelecionado.descricao}</DialogTitle>
                <DialogDescription>
                  {lancamentoSelecionado.tipo === "receita" ? "Receita" : "Despesa"} ·{" "}
                  {dataCurta(lancamentoSelecionado.data)}
                </DialogDescription>
              </DialogHeader>

              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  status={statusUnificadoLancamento(lancamentoSelecionado, hoje)}
                  info={STATUS_INFO_CONTA}
                />
                <span
                  className={cn(
                    "text-sm font-semibold",
                    lancamentoSelecionado.tipo === "receita" ? "text-success" : "text-destructive",
                  )}
                >
                  {moeda(Number(lancamentoSelecionado.valor))}
                </span>
              </div>
              <p className="text-sm text-muted-foreground">
                Forma de pagamento:{" "}
                {FORMAS_PAGAMENTO[lancamentoSelecionado.forma_pagamento] ??
                  lancamentoSelecionado.forma_pagamento}
                {lancamentoSelecionado.forma_pagamento === "cartao" &&
                lancamentoSelecionado.parcelas &&
                lancamentoSelecionado.parcelas > 1
                  ? ` em ${lancamentoSelecionado.parcelas}x`
                  : ""}
              </p>

              {(() => {
                const venda = origens.data?.vendaPorLancamento.get(lancamentoSelecionado.id);
                const daAlimentacao = origens.data?.daAlimentacao.has(lancamentoSelecionado.id);
                // Custo que nasceu de uma fabricação de derivado ou de um
                // registro de reprodução: muda-se lá (excluir o registro apaga
                // a despesa junto).
                const doRegistro = lancamentoSelecionado.producao_id
                  ? "da fabricação de derivado (aba Leite)"
                  : lancamentoSelecionado.reproducao_id
                    ? "do registro de reprodução"
                    : null;
                const lista =
                  lancamentoSelecionado.tipo === "despesa"
                    ? CATEGORIAS_DESPESA
                    : CATEGORIAS_RECEITA;

                if (acaoLancamento === "edicao") {
                  return (
                    <form
                      className="mt-2 grid grid-cols-2 gap-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        salvarEdicao.mutate({
                          id: lancamentoSelecionado.id,
                          tipo: lancamentoSelecionado.tipo,
                          venda: !!venda,
                          statusOriginal: lancamentoSelecionado.status,
                        });
                      }}
                    >
                      <div className="col-span-2 space-y-1.5">
                        <Label htmlFor="ed-descricao">Descrição</Label>
                        <Input
                          id="ed-descricao"
                          value={edDescricao}
                          onChange={(e) => setEdDescricao(e.target.value)}
                          required
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="ed-valor">Valor (R$)</Label>
                        <Input
                          id="ed-valor"
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={edValor}
                          onChange={(e) => setEdValor(e.target.value)}
                          required
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="ed-data">Data</Label>
                        <Input
                          id="ed-data"
                          type="date"
                          value={edData}
                          onChange={(e) => setEdData(e.target.value)}
                          required
                        />
                      </div>
                      <div className="col-span-2 space-y-1.5">
                        <Label htmlFor="ed-categoria">Categoria</Label>
                        <select
                          id="ed-categoria"
                          value={edCategoria}
                          onChange={(e) => setEdCategoria(e.target.value)}
                          className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                        >
                          <option value="">Sem categoria</option>
                          {lista.map((c) => (
                            <option key={c.valor} value={c.valor}>
                              {c.rotulo}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="ed-forma">Forma de pagamento</Label>
                        <select
                          id="ed-forma"
                          value={edForma}
                          onChange={(e) => setEdForma(e.target.value)}
                          className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                        >
                          {Object.entries(FORMAS_PAGAMENTO).map(([v, label]) => (
                            <option key={v} value={v}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </div>
                      {edForma === "cartao" ? (
                        <ParcelasCartao
                          id="ed-parcelas"
                          total={Number(edValor)}
                          value={edParcelas}
                          onChange={setEdParcelas}
                        />
                      ) : null}
                      {venda ? (
                        <div className="col-span-2 space-y-1.5">
                          <Label htmlFor="ed-comprador">Comprador</Label>
                          <Input
                            id="ed-comprador"
                            value={edComprador}
                            onChange={(e) => setEdComprador(e.target.value)}
                          />
                        </div>
                      ) : null}
                      {lancamentoSelecionado.tipo === "receita" ||
                      lancamentoSelecionado.status === "a_pagar" ? (
                        <label className="col-span-2 flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={edRecebido}
                            onChange={(e) => setEdRecebido(e.target.checked)}
                          />
                          {lancamentoSelecionado.tipo === "receita"
                            ? "Já recebi este valor"
                            : "Já paguei este valor"}
                        </label>
                      ) : null}
                      {venda ? (
                        <p className="col-span-2 text-xs text-muted-foreground">
                          A venda acompanha: valor, data e comprador também mudam nela.
                        </p>
                      ) : null}
                      <DialogFooter className="col-span-2">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setAcaoLancamento(null)}
                        >
                          Cancelar
                        </Button>
                        <Button type="submit" disabled={salvarEdicao.isPending}>
                          {salvarEdicao.isPending ? "Salvando..." : "Salvar"}
                        </Button>
                      </DialogFooter>
                    </form>
                  );
                }

                if (acaoLancamento === "estorno" && venda) {
                  return (
                    <div className="mt-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
                      <p className="font-semibold">Estornar esta venda?</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        A venda e esta receita saem do sistema
                        {venda.animal_id || venda.lote
                          ? " e os animais voltam para o rebanho na situação de antes"
                          : ""}
                        . Use quando foi registrada por engano.
                      </p>
                      <div className="mt-3 flex gap-2">
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={estornarVenda.isPending}
                          onClick={() => estornarVenda.mutate(venda.id)}
                        >
                          Estornar venda
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setAcaoLancamento(null)}>
                          Cancelar
                        </Button>
                      </div>
                    </div>
                  );
                }

                if (acaoLancamento === "exclusao") {
                  return (
                    <div className="mt-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
                      <p className="font-semibold">Excluir este lançamento?</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Some do Financeiro, do Início e do relatório. Não dá para desfazer.
                      </p>
                      <div className="mt-3 flex gap-2">
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={excluirLancamento.isPending}
                          onClick={() => excluirLancamento.mutate(lancamentoSelecionado.id)}
                        >
                          Excluir
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setAcaoLancamento(null)}>
                          Cancelar
                        </Button>
                      </div>
                    </div>
                  );
                }

                return (
                  <>
                    {venda ? (
                      <p className="text-xs text-muted-foreground">
                        Veio de uma venda. Ao editar, a venda acompanha. Estorne só se foi
                        registrada por engano.
                      </p>
                    ) : daAlimentacao ? (
                      <p className="text-xs text-muted-foreground">
                        Gerado pela alimentação do lote. Ao editar, o custo e a data do registro em
                        Confinamento acompanham. Para excluir, exclua o registro lá.
                      </p>
                    ) : doRegistro ? (
                      <p className="text-xs text-muted-foreground">
                        Custo {doRegistro}. Para excluir, exclua o registro lá.
                      </p>
                    ) : null}
                    <DialogFooter className="mt-3 flex-wrap gap-2">
                      {
                        <>
                          {venda ? (
                            <Button
                              type="button"
                              variant="ghost"
                              className="text-destructive hover:text-destructive"
                              onClick={() => setAcaoLancamento("estorno")}
                            >
                              <Undo2 className="size-4" aria-hidden="true" />
                              Estornar venda
                            </Button>
                          ) : daAlimentacao || doRegistro ? null : (
                            <Button
                              type="button"
                              variant="ghost"
                              className="text-destructive hover:text-destructive"
                              onClick={() => setAcaoLancamento("exclusao")}
                            >
                              <Trash2 className="size-4" aria-hidden="true" />
                              Excluir
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              setEdDescricao(lancamentoSelecionado.descricao ?? "");
                              setEdValor(String(lancamentoSelecionado.valor ?? ""));
                              setEdData(dataISO(lancamentoSelecionado.data));
                              setEdCategoria(lancamentoSelecionado.categoria ?? "");
                              setEdForma(lancamentoSelecionado.forma_pagamento ?? "dinheiro");
                              setEdParcelas(String(lancamentoSelecionado.parcelas ?? 1));
                              setEdRecebido(
                                lancamentoSelecionado.status !== "a_receber" &&
                                  lancamentoSelecionado.status !== "a_pagar",
                              );
                              setEdComprador(venda?.comprador ?? "");
                              setAcaoLancamento("edicao");
                            }}
                          >
                            <Pencil className="size-4" aria-hidden="true" />
                            Editar
                          </Button>
                        </>
                      }
                      {lancamentoSelecionado.status === "a_receber" ||
                      lancamentoSelecionado.status === "a_pagar" ? (
                        <Button
                          type="button"
                          disabled={marcarRecebido.isPending}
                          onClick={() => marcarRecebido.mutate([lancamentoSelecionado.id])}
                        >
                          <CircleCheck className="size-4" aria-hidden="true" />
                          {lancamentoSelecionado.status === "a_pagar"
                            ? "Marcar como pago"
                            : "Marcar como recebido"}
                        </Button>
                      ) : null}
                    </DialogFooter>
                  </>
                );
              })()}
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ----- Dialog: detalhe da conta ----- */}
      <Dialog open={!!contaSelecionada} onOpenChange={(v) => !v && setContaDetalhe(null)}>
        <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
          {contaSelecionada ? (
            <>
              <DialogHeader>
                <DialogTitle>{contaSelecionada.descricao}</DialogTitle>
                <DialogDescription>
                  {TIPO_LABEL[contaSelecionada.tipo]}
                  {contaSelecionada.pessoa ? ` · ${contaSelecionada.pessoa}` : ""} ·{" "}
                  {dataCurta(contaSelecionada.data_emissao)}
                </DialogDescription>
              </DialogHeader>

              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={contaSelecionada.statusExibido} info={STATUS_INFO_CONTA} />
                <span className="text-sm font-semibold">
                  {moeda(Number(contaSelecionada.valor_total))}
                </span>
                {Number(contaSelecionada.valor_restante) !== Number(contaSelecionada.valor_total) &&
                contaSelecionada.statusExibido !== "cancelado" &&
                contaSelecionada.statusExibido !== "pago" ? (
                  <span className="text-sm text-muted-foreground">
                    restam {moeda(Number(contaSelecionada.valor_restante))}
                  </span>
                ) : null}
              </div>
              {contaSelecionada.observacoes ? (
                <p className="text-sm text-muted-foreground">{contaSelecionada.observacoes}</p>
              ) : null}

              <ul className="mt-2 space-y-2">
                {contaSelecionada.parcelas.map((p) => {
                  const statusP = statusExibicaoParcela(p);
                  return (
                    <li
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3"
                    >
                      <div>
                        <p className="text-sm font-medium">
                          Parcela {p.numero}/{p.total_parcelas} · {moeda(Number(p.valor))}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {statusP === "pago" ? (
                            <>
                              Pago em {dataCurta(p.pago_em)}
                              {p.forma_pagamento
                                ? ` · ${FORMAS_PAGAMENTO[p.forma_pagamento] ?? p.forma_pagamento}`
                                : ""}
                            </>
                          ) : (
                            <>Vence em {dataCurta(p.vencimento)}</>
                          )}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusBadge status={statusP} info={STATUS_INFO_PARCELA} />
                        {statusP !== "cancelado" ? (
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            aria-label={`Editar parcela ${p.numero}`}
                            onClick={() => {
                              setEditandoParcela(p);
                              setEpVencimento(dataISO(p.vencimento));
                              setEpValor(String(p.valor));
                              setEpPagoEm(p.pago_em ? dataISO(p.pago_em) : hoje);
                              setEpForma(
                                p.forma_pagamento || contaSelecionada.forma_pagamento || "dinheiro",
                              );
                            }}
                          >
                            <Pencil className="size-4" aria-hidden="true" />
                          </Button>
                        ) : null}
                        {statusP === "pendente" || statusP === "atrasado" ? (
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => {
                              setPagandoParcela(p);
                              setPagoEm(hoje);
                              setFormaPagamentoBaixa(
                                contaSelecionada.forma_pagamento || "dinheiro",
                              );
                            }}
                          >
                            <CircleCheck className="size-4" aria-hidden="true" />
                            Marcar como{" "}
                            {contaSelecionada.tipo === "a_receber" ? "recebido" : "pago"}
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>

              {contaSelecionada.statusExibido !== "cancelado" ? (
                <DialogFooter className="mt-3 flex-wrap gap-2">
                  {contaSelecionada.statusExibido !== "pago" ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      onClick={() => setCancelando(contaSelecionada.id)}
                    >
                      <Ban className="size-4" aria-hidden="true" />
                      Cancelar conta
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setEcDescricao(contaSelecionada.descricao);
                      setEcValor(String(contaSelecionada.valor_total));
                      setEcData(dataISO(contaSelecionada.data_emissao));
                      setEcPessoa(contaSelecionada.pessoa ?? "");
                      setEcCategoria(contaSelecionada.categoria ?? "");
                      setEcForma(contaSelecionada.forma_pagamento || "dinheiro");
                      setEcObs(contaSelecionada.observacoes ?? "");
                      setEditandoConta(true);
                    }}
                  >
                    <Pencil className="size-4" aria-hidden="true" />
                    Editar conta
                  </Button>
                </DialogFooter>
              ) : null}
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ----- Dialog: baixa de parcela ----- */}
      <Dialog open={!!pagandoParcela} onOpenChange={(v) => !v && setPagandoParcela(null)}>
        <DialogContent>
          {pagandoParcela ? (
            <>
              <DialogHeader>
                <DialogTitle>Confirmar pagamento</DialogTitle>
                <DialogDescription>
                  Parcela {pagandoParcela.numero}/{pagandoParcela.total_parcelas} ·{" "}
                  {moeda(Number(pagandoParcela.valor))}
                </DialogDescription>
              </DialogHeader>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  marcarPagaMutation.mutate();
                }}
              >
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-[160px] flex-1 space-y-1.5">
                    <Label htmlFor="pago-em">Data do pagamento</Label>
                    <Input
                      id="pago-em"
                      type="date"
                      value={pagoEm}
                      onChange={(e) => setPagoEm(e.target.value)}
                      required
                    />
                  </div>
                  <div className="min-w-[160px] flex-1 space-y-1.5">
                    <Label htmlFor="forma-baixa">Forma de pagamento</Label>
                    <select
                      id="forma-baixa"
                      value={formaPagamentoBaixa}
                      onChange={(e) => setFormaPagamentoBaixa(e.target.value)}
                      className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                    >
                      {Object.entries(FORMAS_PAGAMENTO).map(([v, label]) => (
                        <option key={v} value={v}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <DialogFooter className="mt-5">
                  <Button type="button" variant="outline" onClick={() => setPagandoParcela(null)}>
                    Cancelar
                  </Button>
                  <Button type="submit" disabled={marcarPagaMutation.isPending}>
                    Confirmar
                  </Button>
                </DialogFooter>
              </form>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ----- Dialog: editar conta ----- */}
      <Dialog
        open={editandoConta && !!contaSelecionada}
        onOpenChange={(v) => !v && setEditandoConta(false)}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          {contaSelecionada ? (
            <>
              <DialogHeader>
                <DialogTitle>Editar conta</DialogTitle>
                <DialogDescription>
                  Mudar o valor total ajusta as parcelas que ainda não foram pagas.
                </DialogDescription>
              </DialogHeader>
              <form
                className="grid grid-cols-2 gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  salvarConta.mutate(contaSelecionada.id);
                }}
              >
                <div className="col-span-2 space-y-1.5">
                  <Label htmlFor="ec-descricao">Descrição</Label>
                  <Input
                    id="ec-descricao"
                    value={ecDescricao}
                    onChange={(e) => setEcDescricao(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ec-valor">Valor total (R$)</Label>
                  <Input
                    id="ec-valor"
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={ecValor}
                    onChange={(e) => setEcValor(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ec-data">Data da conta</Label>
                  <Input
                    id="ec-data"
                    type="date"
                    value={ecData}
                    onChange={(e) => setEcData(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ec-pessoa">
                    {contaSelecionada.tipo === "a_receber" ? "Cliente" : "Fornecedor"}
                  </Label>
                  <Input
                    id="ec-pessoa"
                    value={ecPessoa}
                    onChange={(e) => setEcPessoa(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ec-forma">Forma de pagamento</Label>
                  <select
                    id="ec-forma"
                    value={ecForma}
                    onChange={(e) => setEcForma(e.target.value)}
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  >
                    {Object.entries(FORMAS_PAGAMENTO).map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-2 space-y-1.5">
                  <Label htmlFor="ec-categoria">Categoria</Label>
                  <select
                    id="ec-categoria"
                    value={ecCategoria}
                    onChange={(e) => setEcCategoria(e.target.value)}
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  >
                    <option value="">Sem categoria</option>
                    {(contaSelecionada.tipo === "a_pagar"
                      ? CATEGORIAS_DESPESA
                      : CATEGORIAS_RECEITA
                    ).map((c) => (
                      <option key={c.valor} value={c.valor}>
                        {c.rotulo}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-2 space-y-1.5">
                  <Label htmlFor="ec-obs">Observações</Label>
                  <Input id="ec-obs" value={ecObs} onChange={(e) => setEcObs(e.target.value)} />
                </div>
                <DialogFooter className="col-span-2">
                  <Button type="button" variant="outline" onClick={() => setEditandoConta(false)}>
                    Cancelar
                  </Button>
                  <Button type="submit" disabled={salvarConta.isPending}>
                    {salvarConta.isPending ? "Salvando..." : "Salvar"}
                  </Button>
                </DialogFooter>
              </form>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ----- Dialog: editar parcela ----- */}
      <Dialog open={!!editandoParcela} onOpenChange={(v) => !v && setEditandoParcela(null)}>
        <DialogContent>
          {editandoParcela ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  Parcela {editandoParcela.numero}/{editandoParcela.total_parcelas}
                </DialogTitle>
                <DialogDescription>
                  {editandoParcela.status === "pago"
                    ? "Corrija a data e a forma do pagamento, ou reabra se foi marcada por engano."
                    : "Mude o vencimento ou o valor desta parcela."}
                </DialogDescription>
              </DialogHeader>
              <form
                className="grid grid-cols-2 gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  salvarParcela.mutate(false);
                }}
              >
                {editandoParcela.status === "pago" ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="ep-pago">Data do pagamento</Label>
                    <Input
                      id="ep-pago"
                      type="date"
                      value={epPagoEm}
                      onChange={(e) => setEpPagoEm(e.target.value)}
                      required
                    />
                  </div>
                ) : (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="ep-venc">Vencimento</Label>
                      <Input
                        id="ep-venc"
                        type="date"
                        value={epVencimento}
                        onChange={(e) => setEpVencimento(e.target.value)}
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="ep-valor">Valor (R$)</Label>
                      <Input
                        id="ep-valor"
                        type="number"
                        step="0.01"
                        min="0.01"
                        value={epValor}
                        onChange={(e) => setEpValor(e.target.value)}
                        required
                      />
                    </div>
                  </>
                )}
                <div className="space-y-1.5">
                  <Label htmlFor="ep-forma">Forma de pagamento</Label>
                  <select
                    id="ep-forma"
                    value={epForma}
                    onChange={(e) => setEpForma(e.target.value)}
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  >
                    {Object.entries(FORMAS_PAGAMENTO).map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <DialogFooter className="col-span-2 flex-wrap gap-2">
                  {editandoParcela.status === "pago" ? (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={salvarParcela.isPending}
                      onClick={() => salvarParcela.mutate(true)}
                    >
                      <Undo2 className="size-4" aria-hidden="true" />
                      Reabrir parcela
                    </Button>
                  ) : null}
                  <Button type="button" variant="outline" onClick={() => setEditandoParcela(null)}>
                    Cancelar
                  </Button>
                  <Button type="submit" disabled={salvarParcela.isPending}>
                    Salvar
                  </Button>
                </DialogFooter>
              </form>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ----- Confirmar cancelamento da conta ----- */}
      <AlertDialog open={!!cancelando} onOpenChange={(v) => !v && setCancelando(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancelar conta?</AlertDialogTitle>
            <AlertDialogDescription>
              A conta e as parcelas ainda pendentes serão marcadas como canceladas. Parcelas já
              pagas continuam no histórico.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => cancelando && cancelarContaMutation.mutate(cancelando)}
            >
              Cancelar conta
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}

function Resumo({ rotulo, valor, classe }: { rotulo: string; valor: string; classe: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{rotulo}</p>
      <p className={`font-display text-xl font-extrabold whitespace-nowrap tabular-nums ${classe}`}>
        {valor}
      </p>
    </div>
  );
}
