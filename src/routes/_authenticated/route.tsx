import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { db } from "@/lib/local-db";
import { useFazenda } from "@/hooks/use-fazenda";
import { EscolherAtividade } from "@/components/EscolherAtividade";
import { useEstagiosAutomaticos } from "@/hooks/use-estagios-automaticos";
import { useEffect } from "react";
import { ProgressoNavegacao } from "@/components/ProgressoNavegacao";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const { data, error } = await db.auth.getUser();
    if (error || !data.user) throw redirect({ to: "/auth" });
    return { user: data.user };
  },
  component: Autenticado,
});

function Autenticado() {
  const { data: fazenda, isLoading } = useFazenda();
  // Convite aberto antes de entrar/criar a conta: volta pra ele.
  useEffect(() => {
    try {
      const pendente = localStorage.getItem("mcd:convite-pendente");
      if (pendente) window.location.assign(`/convite?token=${encodeURIComponent(pendente)}`);
    } catch {
      // sem armazenamento: nada pendente
    }
  }, []);
  useEstagiosAutomaticos(fazenda?.atividades?.length ? fazenda.id : undefined);
  // Enquanto a fazenda chega, um logo discreto em vez de tela em branco.
  if (isLoading) {
    return (
      <div
        role="status"
        aria-busy="true"
        className="flex min-h-screen items-center justify-center bg-background"
      >
        <span className="sr-only">Carregando…</span>
        <img
          src="/logo-icon.png"
          alt=""
          className="size-12 animate-pulse motion-reduce:animate-none"
        />
      </div>
    );
  }
  if (fazenda && (!fazenda.atividades || fazenda.atividades.length === 0)) {
    return <EscolherAtividade fazenda={fazenda} />;
  }
  return (
    <>
      <ProgressoNavegacao />
      <Outlet />
    </>
  );
}
