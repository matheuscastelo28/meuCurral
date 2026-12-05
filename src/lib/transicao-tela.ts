/**
 * Direção da troca de tela, na ordem do menu: ir para uma tela mais à frente
 * (Início → Rebanho) entra pela direita; voltar entra pela esquerda; abrir um
 * detalhe (ficha do animal) avança e fechar volta. Usado pelas transições de
 * tela do navegador (View Transitions), que o roteador dispara.
 */
const ORDEM = [
  "/inicio",
  "/rebanho",
  "/leite",
  "/engorda",
  "/reproducao",
  "/financeiro",
  "/pesagem",
  "/atendimentos",
  "/calendario",
  "/notificacoes",
  "/relatorios",
  "/config",
  "/admin",
];

function posicao(pathname: string): number {
  const partes = pathname.split("/").filter(Boolean);
  const base = ORDEM.indexOf(`/${partes[0] ?? ""}`);
  // Detalhe (ex.: /rebanho/123) fica logo depois da tela de origem.
  return (base < 0 ? ORDEM.length : base) + (partes.length > 1 ? 0.5 : 0);
}

export function tiposDeTransicao(de: string | undefined, para: string): string[] | false {
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ) {
    return false;
  }
  if (!de || de === para) return false;
  const a = posicao(de);
  const b = posicao(para);
  if (a === b) return ["trocar"];
  return [b > a ? "avancar" : "voltar"];
}
