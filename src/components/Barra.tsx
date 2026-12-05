import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Preenchimento de uma barra de progresso: cresce de 0 até o valor ao
 * aparecer e acompanha as mudanças suavemente. Fica dentro de uma "trilha"
 * (div com altura e overflow-hidden). Sem animação para quem reduz movimento.
 */
export function Barra({ pct, className }: { pct: number; className?: string }) {
  const [pronto, setPronto] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setPronto(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const largura = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  return (
    <div
      className={cn(
        "h-full motion-safe:transition-[width] motion-safe:duration-700 motion-safe:ease-out",
        className,
      )}
      style={{ width: `${pronto ? largura : 0}%` }}
    />
  );
}
