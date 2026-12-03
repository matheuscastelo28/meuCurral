import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { db } from "@/lib/local-db";
import { dataCurta, moeda } from "@/lib/formato";
import { cn } from "@/lib/utils";

function Numero({
  rotulo,
  valor,
  nota,
}: {
  rotulo: string;
  valor: number | string;
  nota?: string;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">{rotulo}</p>
      <p className="mt-1 text-2xl font-semibold">{valor}</p>
      {nota ? <p className="mt-0.5 text-xs text-muted-foreground">{nota}</p> : null}
    </div>
  );
}

const STATUS: Record<string, string> = {
  ativa: "Ativa",
  pausada: "Pausada",
  cancelada: "Cancelada",
};

/** Números da base e dos assinantes (só leitura; o servidor confere o administrador). */
export function PainelNumeros() {
  const painel = useQuery({
    queryKey: ["admin-painel"],
    queryFn: async () => {
      const { data, error } = await db.adminPainel.carregar();
      if (error) throw new Error(error.message);
      return data!;
    },
    staleTime: 60_000,
  });

  if (painel.isLoading) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Carregando…
      </p>
    );
  }
  if (painel.isError || !painel.data) {
    return <p className="text-sm text-destructive">Não conseguimos montar o painel agora.</p>;
  }
  const p = painel.data;
  const desde = p.uso.registros_desde ? dataCurta(p.uso.registros_desde.slice(0, 10)) : null;

  return (
    <div className="space-y-6">
      <section aria-label="Contas" className="space-y-2">
        <h2 className="text-sm font-semibold">Contas</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Numero rotulo="Contas criadas" valor={p.contas.total} />
          <Numero rotulo="Novas em 7 dias" valor={p.contas.novas_7d} />
          <Numero rotulo="Novas em 30 dias" valor={p.contas.novas_30d} />
          <Numero rotulo="Acesso total" valor={p.contas.acesso_total} nota="criadas até 13/11" />
          <Numero rotulo="Nos planos" valor={p.contas.nos_planos} />
          <Numero rotulo="Fazendas · animais" valor={`${p.base.fazendas} · ${p.base.animais}`} />
        </div>
        <ul className="text-xs text-muted-foreground">
          {p.contas.por_plano.map((x) => (
            <li key={x.plano}>
              {x.plano}: {x.quantidade}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="Uso" className="space-y-2">
        <h2 className="text-sm font-semibold">Uso</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Numero rotulo="Ativas em 7 dias" valor={p.uso.ativas_7d} />
          <Numero rotulo="Ativas em 30 dias" valor={p.uso.ativas_30d} />
          <Numero
            rotulo="Sem acesso registrado"
            valor={p.uso.sem_acesso_registrado}
            nota="nunca entraram desde o início do registro"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {desde
            ? `Os registros de acesso começam em ${desde}; quem usou só antes disso aparece como sem acesso registrado.`
            : "Ainda não há registros de acesso."}
        </p>
      </section>

      <section aria-label="Assinaturas" className="space-y-2">
        <h2 className="text-sm font-semibold">Assinaturas</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Numero rotulo="Ativas" valor={p.assinaturas.ativas} />
          <Numero rotulo="Pausadas" valor={p.assinaturas.pausadas} />
          <Numero
            rotulo="Canceladas com acesso"
            valor={p.assinaturas.canceladas_com_acesso}
            nota="ainda dentro do período pago"
          />
          <Numero rotulo="Vencem em 7 dias" valor={p.vencimentos_7d} />
          <Numero rotulo="Vencem em 30 dias" valor={p.vencimentos_30d} />
        </div>
        {p.assinantes.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum assinante ainda.</p>
        ) : (
          <ul className="space-y-2">
            {p.assinantes.map((a, i) => (
              <li key={i} className="rounded-lg border border-border p-3 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold">{a.fazenda}</p>
                    <p className="text-xs text-muted-foreground">
                      {[a.dono, a.email, a.local].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-2 py-0.5 text-xs font-medium",
                      a.status === "ativa"
                        ? "bg-accent text-primary"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {STATUS[a.status] ?? a.status}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {a.plano} {a.periodo} · {moeda(a.valor)} · {a.meio}
                  {a.desde ? ` · desde ${dataCurta(a.desde.slice(0, 10))}` : ""}
                  {a.vence_em
                    ? a.status === "ativa"
                      ? ` · próxima cobrança ~${dataCurta(a.vence_em.slice(0, 10))}`
                      : ` · acesso até ${dataCurta(a.vence_em.slice(0, 10))}`
                    : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Perto do limite" className="space-y-2">
        <h2 className="text-sm font-semibold">Perto do limite de cabeças</h2>
        {p.perto_do_limite.length === 0 ? (
          <p className="text-sm text-muted-foreground">Ninguém com 80% ou mais do limite.</p>
        ) : (
          <ul className="space-y-2">
            {p.perto_do_limite.map((f, i) => (
              <li key={i} className="rounded-lg border border-border p-3 text-sm">
                <p className="font-semibold">
                  {f.fazenda}{" "}
                  <span className="font-normal text-muted-foreground">
                    · {f.usados} de {f.limite} ({f.plano})
                  </span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {[f.dono, f.email].filter(Boolean).join(" · ")}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="text-xs text-muted-foreground">
        Dados de contato só para atendimento do serviço. Sem CPF nem dados de cartão.
      </p>
    </div>
  );
}
