import { useEffect, useRef, useState } from "react";

/**
 * Descobre quais itens de uma lista acabaram de aparecer (animal, lançamento,
 * lote recém-criado) para destacá-los por um instante. A primeira carga da
 * lista não destaca nada; só o que chega depois dela. Passe todas as chaves da
 * lista (sem filtro), pra trocar um filtro não parecer "item novo".
 * `escopo` (por exemplo o id da fazenda) zera tudo quando muda.
 */
export function useDestaqueNovos(
  chaves: readonly string[] | undefined,
  escopo?: string | null,
  duracaoMs = 2500,
): ReadonlySet<string> {
  const vistas = useRef<Set<string> | null>(null);
  const escopoAnterior = useRef<string | null | undefined>(escopo);
  const relogio = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [novas, setNovas] = useState<ReadonlySet<string>>(() => new Set());
  const assinatura = chaves ? chaves.join("|") : null;

  useEffect(() => {
    if (!chaves) return;
    if (escopoAnterior.current !== escopo) {
      escopoAnterior.current = escopo;
      vistas.current = null;
    }
    if (vistas.current === null) {
      vistas.current = new Set(chaves);
      return;
    }
    const conhecidas = vistas.current;
    const ineditas = chaves.filter((c) => !conhecidas.has(c));
    if (ineditas.length === 0) return;
    for (const c of ineditas) conhecidas.add(c);
    setNovas(new Set(ineditas));
    if (relogio.current) clearTimeout(relogio.current);
    relogio.current = setTimeout(() => setNovas(new Set()), duracaoMs);
    // chaves e duracaoMs entram pela assinatura / constante
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assinatura, escopo]);

  useEffect(
    () => () => {
      if (relogio.current) clearTimeout(relogio.current);
    },
    [],
  );

  return novas;
}
