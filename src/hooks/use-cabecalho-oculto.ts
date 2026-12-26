import { useEffect, useState } from "react";

/** Movimento mínimo do dedo, em px, para esconder ou mostrar (ignora tremidas). */
const FOLGA = 8;
/** Perto do topo o cabeçalho fica sempre visível. */
const TOPO = 64;

/** true enquanto a página desliza para baixo; volta a false ao deslizar para cima. */
export function useCabecalhoOculto() {
  const [oculto, setOculto] = useState(false);

  useEffect(() => {
    let anterior = window.scrollY;
    function aoRolar() {
      const y = window.scrollY;
      if (y <= TOPO) {
        setOculto(false);
        anterior = y;
        return;
      }
      if (Math.abs(y - anterior) < FOLGA) return;
      setOculto(y > anterior);
      anterior = y;
    }
    window.addEventListener("scroll", aoRolar, { passive: true });
    return () => window.removeEventListener("scroll", aoRolar);
  }, []);

  return oculto;
}
