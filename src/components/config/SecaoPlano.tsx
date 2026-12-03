import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CreditCard, ExternalLink, Minus, QrCode, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { db } from "@/lib/local-db";
import { useLimitePlano } from "@/hooks/use-fazenda";
import { getPlano, PLANOS, usoCabecasTexto } from "@/lib/planos";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { dataCurta } from "@/lib/formato";
import { cn } from "@/lib/utils";
import { CartaoConfig } from "./CartaoConfig";

const PLANOS_ASSINAVEIS = PLANOS.filter((p) => p.valorMensal);

const MENSAGEM_STATUS: Record<string, string> = {
  ativa: "Assinatura confirmada! Seu plano já está liberado.",
  pendente: "O pagamento ainda não foi confirmado. Pode levar alguns minutos.",
  pausada: "A assinatura está pausada: há um pagamento em atraso.",
  cancelada: "A assinatura foi cancelada.",
};

export function SecaoPlano() {
  const queryClient = useQueryClient();
  const { plano, usados, limite } = useLimitePlano();
  const pct = Number.isFinite(limite) ? Math.min(100, Math.round((usados / limite) * 100)) : 0;
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const [anual, setAnual] = useState(false);
  const [email, setEmail] = useState("");
  const [forma, setForma] = useState<"cartao" | "pix" | "boleto">("cartao");
  const [cpfCnpj, setCpfCnpj] = useState("");
  const [confirmarCancelamento, setConfirmarCancelamento] = useState(false);

  const info = useQuery({
    queryKey: ["assinatura"],
    queryFn: async () => {
      const { data, error } = await db.assinatura.minha();
      if (error) throw new Error(error.message);
      return data!;
    },
  });

  function atualizarTudo() {
    queryClient.invalidateQueries({ queryKey: ["assinatura"] });
    queryClient.invalidateQueries({ queryKey: ["fazenda"] });
  }

  const sincronizar = useMutation({
    mutationFn: async () => {
      const { data, error } = await db.assinatura.sincronizar();
      if (error) throw new Error(error.message);
      return data?.status ?? null;
    },
    onSuccess: (status) => {
      if (status) toast.message(MENSAGEM_STATUS[status] ?? `Status: ${status}`);
      atualizarTudo();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Volta do checkout do Mercado Pago (?assinatura=retorno): confere na hora.
  const conferiuRetorno = useRef(false);
  useEffect(() => {
    if (conferiuRetorno.current || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("assinatura") !== "retorno") return;
    conferiuRetorno.current = true;
    for (const p of ["assinatura", "preapproval_id", "collection_id", "status"]) params.delete(p);
    const resto = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${resto ? `?${resto}` : ""}#plano`,
    );
    document.getElementById("plano")?.scrollIntoView({ behavior: "smooth" });
    sincronizar.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Assinatura pendente (pagou pelo app, fechou a aba, aviso atrasado...):
  // ao abrir a tela, confere uma vez no Mercado Pago, sem alarde.
  const conferiuPendente = useRef(false);
  const statusAtual = info.data?.assinatura?.status;
  useEffect(() => {
    if (statusAtual !== "pendente" || conferiuPendente.current) return;
    conferiuPendente.current = true;
    void db.assinatura.sincronizar().then(({ data }) => {
      if (data?.status && data.status !== "pendente") {
        if (data.status === "ativa") toast.success(MENSAGEM_STATUS["ativa"] ?? "Plano liberado.");
        atualizarTudo();
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusAtual]);

  const iniciar = useMutation({
    mutationFn: async (planoId: string) => {
      const { data, error } = await db.assinatura.iniciar({
        plano: planoId,
        email,
        periodo: anual ? "anual" : "mensal",
      });
      if (error) throw new Error(error.message);
      return data!.initPoint;
    },
    onSuccess: (initPoint) => {
      toast.message("Levando você para o Mercado Pago…");
      window.location.assign(initPoint);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const iniciarPixBoleto = useMutation({
    mutationFn: async (planoId: string) => {
      const { data, error } = await db.assinatura.iniciarPixBoleto({
        plano: planoId,
        periodo: anual ? "anual" : "mensal",
        forma: forma === "boleto" ? "boleto" : "pix",
        cpfCnpj,
      });
      if (error) throw new Error(error.message);
      return data!.pagamentoUrl;
    },
    onSuccess: (url) => {
      atualizarTudo();
      if (url) {
        toast.message("Abrindo a cobrança…");
        window.location.assign(url);
      } else {
        toast.message("Cobrança criada. Toque em “Conferir” para abrir o pagamento.");
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancelar = useMutation({
    mutationFn: async () => {
      const { data, error } = await db.assinatura.cancelar();
      if (error) throw new Error(error.message);
      return data?.acessoAte ?? null;
    },
    onSuccess: (acessoAte) => {
      toast.success(
        acessoAte
          ? `Assinatura cancelada. Nada mais será cobrado; seu plano continua até ${dataCurta(acessoAte.slice(0, 10))}.`
          : "Assinatura cancelada. Seu plano voltou para o Grátis.",
      );
      setConfirmarCancelamento(false);
      atualizarTudo();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const r = plano.recursos;
  const recursos = [
    { rotulo: "Rebanho, manejo, agenda e leite", tem: true },
    { rotulo: "Reprodução completa (histórico de partos por animal)", tem: r.reproducaoCompleta },
    {
      rotulo: "Confinamento completo (GMD, conversão, custo/kg, arroba)",
      tem: r.confinamentoCompleto,
    },
    { rotulo: "Indicadores (GMD, DEL, taxa de prenhez)", tem: r.indicadores },
    {
      rotulo: "Índices avançados (fêmeas improdutivas, intervalo entre partos)",
      tem: r.indicesAvancados,
    },
    {
      rotulo: "Financeiro completo (contas, parcelas, custo por lote e animal)",
      tem: r.financeiroCompleto,
    },
    { rotulo: "Relatórios em PDF e Excel com cabeçalho da fazenda", tem: r.relatoriosCompletos },
    { rotulo: "Alertas por e-mail", tem: r.alertasEmail },
    { rotulo: "Veterinário convidado, com relatório mensal", tem: r.veterinarioConvidado },
    { rotulo: "Exportar seus dados", tem: r.exportarDados },
    {
      rotulo: `${Number.isFinite(plano.limiteUsuarios) ? plano.limiteUsuarios : "Vários"} ${plano.limiteUsuarios === 1 ? "usuário" : "usuários"} na fazenda`,
      tem: true,
    },
  ];

  const assinatura = info.data?.assinatura ?? null;
  const pixBoleto = assinatura?.provedor === "asaas";
  const nomeForma = assinatura?.formaPagamento === "boleto" ? "boleto" : "Pix";
  const semPagamento = !info.data?.configurado && !info.data?.pixBoletoConfigurado;
  const planoAssinatura = assinatura ? getPlano(assinatura.plano) : null;
  const valorTexto = (v: number) =>
    v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  return (
    <CartaoConfig id="plano" titulo="Plano e uso">
      <p className="text-sm font-semibold">Plano {plano.nome}</p>
      <p className="mt-1 text-sm text-muted-foreground">
        {usoCabecasTexto(usados, limite)} no rebanho.
      </p>
      {Number.isFinite(limite) ? (
        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={pct >= 100 ? "h-full bg-destructive" : "h-full bg-primary"}
            style={{ width: `${pct}%` }}
          />
        </div>
      ) : null}
      <ul className="mt-4 space-y-2">
        {recursos.map((r) => (
          <li key={r.rotulo} className="flex gap-2 text-sm">
            {r.tem ? (
              <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            ) : (
              <Minus className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span className={r.tem ? "" : "text-muted-foreground"}>{r.rotulo}</span>
          </li>
        ))}
      </ul>

      <div className="mt-5 border-t border-border pt-4">
        {info.isLoading ? (
          <p className="text-sm text-muted-foreground">Carregando assinatura…</p>
        ) : info.data?.acessoTotal ? (
          <p className="rounded-lg bg-accent px-3 py-2 text-sm">
            Sua conta tem <strong>acesso total</strong>, sem limite de cabeças, por ter sido criada
            antes dos planos. Não precisa assinar.
          </p>
        ) : assinatura && (assinatura.status === "ativa" || assinatura.status === "pausada") ? (
          <div
            className={cn(
              "rounded-lg border p-3 text-sm",
              assinatura.status === "ativa"
                ? "border-primary/30 bg-accent"
                : "border-warning/40 bg-warning/10",
            )}
          >
            <p className="font-semibold">
              {assinatura.status === "ativa" ? "Assinatura ativa" : "Assinatura pausada"} · Plano{" "}
              {planoAssinatura?.nome} · {valorTexto(assinatura.valor)}
              {assinatura.periodo === "anual" ? "/ano" : "/mês"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {pixBoleto
                ? assinatura.status === "ativa"
                  ? `Pago até ${assinatura.pagoAte ? dataCurta(assinatura.pagoAte.slice(0, 10)) : "—"}. A cada ${assinatura.periodo === "anual" ? "ano" : "mês"} chega uma cobrança por ${nomeForma}; é só pagar até o vencimento. Você pode cancelar quando quiser.`
                  : "O pagamento passou do prazo e o plano voltou ao Grátis. Pague a cobrança em aberto para liberar o plano de novo."
                : assinatura.status === "ativa"
                  ? `Cobrança ${assinatura.periodo === "anual" ? "anual" : "mensal"} pelo Mercado Pago. Você pode cancelar quando quiser.`
                  : "O Mercado Pago não conseguiu cobrar. Atualize o meio de pagamento na sua conta do Mercado Pago."}
            </p>
            {pixBoleto && assinatura.pagamentoUrl ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-xs">
                  {assinatura.vencimento
                    ? `Cobrança em aberto, vence em ${dataCurta(assinatura.vencimento)}.`
                    : "Há uma cobrança em aberto."}
                </span>
                <Button size="sm" asChild>
                  <a href={assinatura.pagamentoUrl}>
                    <QrCode className="size-4" aria-hidden="true" />
                    Pagar com {nomeForma}
                  </a>
                </Button>
              </div>
            ) : null}
            {confirmarCancelamento ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-xs">
                  Cancelar a assinatura? Nada mais será cobrado e o plano continua até o fim do
                  período já pago; depois a conta volta ao Grátis.
                </span>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={cancelar.isPending}
                  onClick={() => cancelar.mutate()}
                >
                  {cancelar.isPending ? "Cancelando…" : "Sim, cancelar"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmarCancelamento(false)}>
                  Voltar
                </Button>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setConfirmarCancelamento(true)}>
                  Cancelar assinatura
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={sincronizar.isPending}
                  onClick={() => sincronizar.mutate()}
                >
                  <RefreshCw className="size-4" aria-hidden="true" />
                  Conferir status
                </Button>
              </div>
            )}
          </div>
        ) : (
          <>
            {assinatura?.status === "cancelada" &&
            assinatura.acessoAte &&
            new Date(assinatura.acessoAte) > new Date() ? (
              <div className="mb-4 rounded-lg border border-border bg-accent p-3 text-sm">
                <p className="font-semibold">
                  Assinatura cancelada · Plano {planoAssinatura?.nome} até{" "}
                  {dataCurta(assinatura.acessoAte.slice(0, 10))}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Nada mais será cobrado. Você usa o plano até o fim do período já pago; depois a
                  conta volta ao Grátis, com todos os dados. Se quiser continuar, é só assinar de
                  novo abaixo.
                </p>
              </div>
            ) : null}
            {assinatura?.status === "pendente" ? (
              <div className="mb-4 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
                <p className="font-semibold">
                  {pixBoleto
                    ? `Aguardando o pagamento do ${nomeForma} · Plano ${planoAssinatura?.nome}`
                    : `Aguardando o Mercado Pago confirmar o Plano ${planoAssinatura?.nome}`}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {pixBoleto
                    ? `Pague a cobrança por ${nomeForma} para liberar o plano. O Pix cai na hora; o boleto pode levar até 2 dias úteis. Se já pagou, confira o status.`
                    : "Se você não terminou o pagamento, continue de onde parou. Se já pagou, confira o status. Pagamento recusado? Tente outro cartão ou pague pelo app do Mercado Pago, entrando com a sua conta."}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(pixBoleto ? assinatura.pagamentoUrl : assinatura.initPoint) ? (
                    <Button size="sm" asChild>
                      <a href={(pixBoleto ? assinatura.pagamentoUrl : assinatura.initPoint) ?? "#"}>
                        <ExternalLink className="size-4" aria-hidden="true" />
                        {pixBoleto ? `Abrir ${nomeForma}` : "Continuar pagamento"}
                      </a>
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={sincronizar.isPending}
                    onClick={() => sincronizar.mutate()}
                  >
                    <RefreshCw className="size-4" aria-hidden="true" />
                    {sincronizar.isPending ? "Conferindo…" : "Já paguei, conferir"}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold">Assinar um plano</p>
              <div className="inline-flex rounded-lg bg-muted p-1" role="tablist">
                {(
                  [
                    [false, "Mensal"],
                    [true, "Anual"],
                  ] as const
                ).map(([valor, rotulo]) => (
                  <button
                    key={rotulo}
                    type="button"
                    role="tab"
                    aria-selected={anual === valor}
                    onClick={() => setAnual(valor)}
                    className={cn(
                      "rounded-md px-3 py-1 text-sm font-medium",
                      anual === valor
                        ? "bg-background shadow-sm"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {rotulo}
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {PLANOS_ASSINAVEIS.map((p) => (
                <div
                  key={p.id}
                  className={cn(
                    "flex flex-col rounded-xl border p-4",
                    escolhido === p.id ? "border-primary bg-accent/50" : "border-border",
                  )}
                >
                  <p className="text-sm font-semibold">{p.nome}</p>
                  <p className="font-display text-2xl font-extrabold">
                    {valorTexto(anual && p.valorAnual ? p.valorAnual : p.valorMensal!)}
                    <span className="text-xs font-normal text-muted-foreground">
                      {anual && p.valorAnual ? "/ano" : "/mês"}
                    </span>
                  </p>
                  {anual && p.valorAnual ? (
                    <p className="text-xs text-muted-foreground">
                      equivale a {valorTexto(p.valorAnual / 12)}/mês
                    </p>
                  ) : null}
                  <ul className="mt-2 flex-1 space-y-1">
                    {p.beneficios.map((b) => (
                      <li key={b} className="flex gap-1.5 text-xs text-muted-foreground">
                        <Check
                          className="mt-0.5 size-3.5 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                        {b}
                      </li>
                    ))}
                  </ul>
                  {escolhido === p.id ? (
                    <form
                      className="mt-3 space-y-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (forma === "cartao") iniciar.mutate(p.id);
                        else iniciarPixBoleto.mutate(p.id);
                      }}
                    >
                      <fieldset className="space-y-1.5">
                        <legend className="text-xs font-medium">Como quer pagar?</legend>
                        <div className="flex flex-wrap gap-1.5">
                          {(
                            [
                              ["cartao", "Cartão", info.data?.configurado],
                              ["pix", "Pix", info.data?.pixBoletoConfigurado],
                              ["boleto", "Boleto", info.data?.pixBoletoConfigurado],
                            ] as const
                          )
                            .filter(([, , disponivel]) => disponivel)
                            .map(([id, rotulo]) => (
                              <button
                                key={id}
                                type="button"
                                aria-pressed={forma === id}
                                onClick={() => setForma(id)}
                                className={cn(
                                  "h-8 rounded-md border px-3 text-xs font-medium",
                                  forma === id
                                    ? "border-primary bg-primary text-primary-foreground"
                                    : "border-input bg-background",
                                )}
                              >
                                {rotulo}
                              </button>
                            ))}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {forma === "cartao"
                            ? "Cartão de crédito: cobrado sozinho, todo período."
                            : "Pix ou boleto: a cada período chega uma cobrança para você pagar até o vencimento."}
                        </p>
                      </fieldset>
                      {forma === "cartao" ? (
                        <>
                          <Label htmlFor={`email-mp-${p.id}`} className="text-xs">
                            E-mail da sua conta no Mercado Pago
                          </Label>
                          <Input
                            id={`email-mp-${p.id}`}
                            type="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            required
                          />
                        </>
                      ) : (
                        <>
                          <Label htmlFor={`cpf-${p.id}`} className="text-xs">
                            CPF ou CNPJ de quem paga
                          </Label>
                          <Input
                            id={`cpf-${p.id}`}
                            inputMode="numeric"
                            autoComplete="off"
                            value={cpfCnpj}
                            onChange={(e) => setCpfCnpj(e.target.value)}
                            placeholder="Só números"
                            required
                          />
                          <p className="text-xs text-muted-foreground">
                            Vai para o Asaas, que emite a cobrança em seu nome. Não guardamos.
                          </p>
                        </>
                      )}
                      <Button
                        type="submit"
                        className="w-full"
                        disabled={iniciar.isPending || iniciarPixBoleto.isPending}
                      >
                        <CreditCard className="size-4" aria-hidden="true" />
                        {iniciar.isPending || iniciarPixBoleto.isPending
                          ? "Abrindo…"
                          : "Ir para o pagamento"}
                      </Button>
                    </form>
                  ) : (
                    <Button
                      className="mt-3"
                      variant={plano.id === p.id ? "outline" : "default"}
                      disabled={semPagamento || plano.id === p.id}
                      onClick={() => {
                        setForma(info.data?.configurado ? "cartao" : "pix");
                        setEscolhido(p.id);
                        setEmail(info.data?.email ?? "");
                      }}
                    >
                      {plano.id === p.id ? "Plano atual" : `Assinar ${p.nome}`}
                    </Button>
                  )}
                </div>
              ))}
            </div>
            {semPagamento ? (
              <p className="mt-3 text-xs text-muted-foreground">
                O pagamento online está sendo configurado. Enquanto isso, fale com a gente para
                mudar de plano.
              </p>
            ) : (
              <p className="mt-3 text-xs text-muted-foreground">
                Cartão de crédito (Mercado Pago, cobrado sozinho) ou Pix e boleto (Asaas, uma
                cobrança a cada período). Cancele quando quiser.
              </p>
            )}
          </>
        )}
      </div>

      <p className="mt-4 text-xs text-muted-foreground">
        Dúvidas sobre planos? Fale com a gente em{" "}
        <a
          className="text-primary underline underline-offset-4"
          href="mailto:contato@curralonline.com"
        >
          contato@curralonline.com
        </a>
        .
      </p>
    </CartaoConfig>
  );
}
