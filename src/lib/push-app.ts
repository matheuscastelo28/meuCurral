/**
 * Notificações dentro do app Android (plugin nativo + Firebase). No navegador
 * quem cuida é o Web Push (AvisosForaDoSistema.tsx e public/sw.js).
 */
import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";

/** Mesmo id usado no envio (push-fcm.server.ts) e no AndroidManifest.xml. */
const CANAL_AVISOS = "avisos";
const CHAVE_TOKEN = "mcd:push-app-token";
const CHAVE_DESLIGADO = "mcd:push-app-desligado";

/** Está no app Android (e não no navegador)? */
export function noAppAndroid() {
  return Capacitor.getPlatform() === "android";
}

/** App instalado antes das notificações não tem o plugin: precisa atualizar. */
export function appTemPush() {
  return noAppAndroid() && Capacitor.isPluginAvailable("PushNotifications");
}

function ler(chave: string): string | null {
  try {
    return localStorage.getItem(chave);
  } catch {
    return null;
  }
}

function gravar(chave: string, valor: string | null) {
  try {
    if (valor === null) localStorage.removeItem(chave);
    else localStorage.setItem(chave, valor);
  } catch {
    // sem armazenamento: só não lembra
  }
}

/** Token deste aparelho já cadastrado no servidor. */
export const tokenAparelhoSalvo = () => ler(CHAVE_TOKEN);
export const guardarTokenAparelho = (token: string | null) => gravar(CHAVE_TOKEN, token);

/** A pessoa desativou neste aparelho: não religar sozinho ao abrir o app. */
export const avisosDesligadosNoApp = () => ler(CHAVE_DESLIGADO) === "1";
export const marcarAvisosDesligados = (v: boolean) => gravar(CHAVE_DESLIGADO, v ? "1" : null);

export async function permissaoDoApp() {
  return (await PushNotifications.checkPermissions()).receive;
}

/** Abre a pergunta do Android (13+); nas versões antigas já vem liberado. */
export async function pedirPermissaoDoApp() {
  return (await PushNotifications.requestPermissions()).receive;
}

/** Registra no Firebase e devolve o token deste aparelho. */
export async function registrarNoFirebase(): Promise<string> {
  await PushNotifications.createChannel({
    id: CANAL_AVISOS,
    name: "Avisos da fazenda",
    description: "Compromissos, vencimentos e partos do dia seguinte",
    importance: 4,
    vibration: true,
  });
  let concluir: (token: string) => void = () => {};
  let falhar: (erro: Error) => void = () => {};
  const resultado = new Promise<string>((ok, erro) => {
    concluir = ok;
    falhar = erro;
  });
  const limite = setTimeout(() => falhar(new Error("O Firebase não respondeu.")), 20_000);
  const ouvintes = await Promise.all([
    PushNotifications.addListener("registration", (t) => concluir(t.value)),
    PushNotifications.addListener("registrationError", (e) => falhar(new Error(e.error))),
  ]);
  try {
    // Junto, para uma falha do register() não deixar `resultado` sem tratamento.
    const [token] = await Promise.all([resultado, PushNotifications.register()]);
    return token;
  } finally {
    clearTimeout(limite);
    for (const o of ouvintes) void o.remove();
  }
}

/** Chama `abrir` com o caminho do sistema quando a pessoa toca na notificação. */
export function aoTocarNotificacao(abrir: (caminho: string) => void): () => void {
  const ouvinte = PushNotifications.addListener("pushNotificationActionPerformed", (acao) => {
    const url: unknown = acao.notification.data?.url;
    // Só caminho interno ("/notificacoes"), nunca outro site.
    abrir(typeof url === "string" && /^\/(?![/\\])/.test(url) ? url : "/notificacoes");
  });
  return () => void ouvinte.then((o) => o.remove());
}
