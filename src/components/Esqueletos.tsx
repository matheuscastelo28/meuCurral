import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * Esqueletos de carregamento: no lugar do vazio ou do "0" enquanto os dados
 * chegam, pra tela não piscar "Nenhum animal cadastrado" antes da lista.
 * O texto para leitor de tela avisa que está carregando.
 */
function Aviso() {
  return <span className="sr-only">Carregando…</span>;
}

/** Cartões em grade, no formato dos cartões de animal do Rebanho. */
export function GradeEsqueleto({ itens = 6, className }: { itens?: number; className?: string }) {
  return (
    <div
      role="status"
      aria-busy="true"
      className={cn("grid gap-3 sm:grid-cols-2 lg:grid-cols-3", className)}
    >
      <Aviso />
      {Array.from({ length: itens }, (_, i) => (
        <div key={i} className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-5 w-14 rounded-full" />
          </div>
          <Skeleton className="h-4 w-24" />
          <div className="grid grid-cols-3 gap-3">
            <Skeleton className="h-8" />
            <Skeleton className="h-8" />
            <Skeleton className="h-8" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Linhas de lista (lançamentos, registros de leite). */
export function ListaEsqueleto({ linhas = 5, className }: { linhas?: number; className?: string }) {
  return (
    <div
      role="status"
      aria-busy="true"
      className={cn("divide-y divide-border rounded-xl border border-border bg-card", className)}
    >
      <Aviso />
      {Array.from({ length: linhas }, (_, i) => (
        <div key={i} className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
          <Skeleton className="h-5 w-20" />
        </div>
      ))}
    </div>
  );
}

/** Barras da distribuição do rebanho. */
export function BarrasEsqueleto({ barras = 3 }: { barras?: number }) {
  return (
    <div role="status" aria-busy="true" className="mt-4 space-y-3">
      <Aviso />
      {Array.from({ length: barras }, (_, i) => (
        <div key={i} className="space-y-1.5">
          <div className="flex justify-between">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 w-6" />
          </div>
          <Skeleton className="h-2 w-full rounded-full" />
        </div>
      ))}
    </div>
  );
}
