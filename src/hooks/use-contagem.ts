import { useEffect, useRef, useState } from "react";

/**
 * Número que "sobe" até o valor final (contagem rápida ao carregar ou mudar).
 * Sem animação para quem reduz movimento no aparelho, e nada de animar
 * enquanto `ativo` é falso (ex.: dados ainda carregando).
 */
export function useContagem(alvo: number, ativo = true, duracaoMs = 700): number {
  const [valor, setValor] = useState(alvo);
  const atual = useRef(alvo);
  const jaAnimou = useRef(false);

  useEffect(() => {
    if (!ativo || !Number.isFinite(alvo)) {
      atual.current = alvo;
      setValor(alvo);
      return;
    }
    const reduz =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const de = jaAnimou.current ? atual.current : 0;
    jaAnimou.current = true;
    if (reduz || de === alvo) {
      atual.current = alvo;
      setValor(alvo);
      return;
    }
    const casas = Number.isInteger(alvo) ? 0 : 2;
    const fator = 10 ** casas;
    const inicio = performance.now();
    let quadro = 0;
    const passo = (agora: number) => {
      const t = Math.min(1, (agora - inicio) / duracaoMs);
      const suave = 1 - (1 - t) ** 3;
      const v = Math.round((de + (alvo - de) * suave) * fator) / fator;
      atual.current = v;
      setValor(v);
      if (t < 1) quadro = requestAnimationFrame(passo);
    };
    quadro = requestAnimationFrame(passo);
    return () => cancelAnimationFrame(quadro);
  }, [alvo, ativo, duracaoMs]);

  return valor;
}
