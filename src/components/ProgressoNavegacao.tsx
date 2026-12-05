import { useEffect, useState } from "react";
import { useRouterState } from "@tanstack/react-router";

/**
 * Barra fina no topo enquanto a troca de tela carrega. Só aparece se passar
 * de ~150 ms, pra navegação rápida não piscar nada.
 */
export function ProgressoNavegacao() {
  const carregando = useRouterState({ select: (s) => s.isLoading });
  const [visivel, setVisivel] = useState(false);

  useEffect(() => {
    if (!carregando) {
      setVisivel(false);
      return;
    }
    const id = setTimeout(() => setVisivel(true), 150);
    return () => clearTimeout(id);
  }, [carregando]);

  if (!visivel) return null;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-0.5 overflow-hidden bg-primary/15"
    >
      <div className="progresso-navegacao h-full w-2/5 rounded-full bg-primary" />
    </div>
  );
}
