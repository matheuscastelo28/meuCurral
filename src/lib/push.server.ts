/**
 * Notificações push para o navegador (Web Push) e para o app Android (Firebase,
 * ver push-fcm.server.ts). O par de chaves VAPID do Web Push nasce na primeira vez que é preciso e fica na tabela config_servidor, então
 * não depende de variável de ambiente.
 */
import * as webpushNs from "web-push";
import type { Sql } from "./pg.server";

// CommonJS: conforme o empacotador, as funções vêm em `default` ou no próprio módulo.
const webpush: typeof webpushNs =
  (webpushNs as unknown as { default?: typeof webpushNs }).default ?? webpushNs;

const ASSUNTO = "mailto:contato@curralonline.com";

export async function chavesVapid(sql: Sql): Promise<{ publica: string; privada: string }> {
  const ler = async () => {
    const linhas: { chave: string; valor: string }[] = await sql`
      select chave, valor from config_servidor where chave in ('vapid_publica', 'vapid_privada')`;
    const publica = linhas.find((l) => l.chave === "vapid_publica")?.valor;
    const privada = linhas.find((l) => l.chave === "vapid_privada")?.valor;
    return publica && privada ? { publica, privada } : null;
  };
  const existentes = await ler();
  if (existentes) return existentes;
  const novas = webpush.generateVAPIDKeys();
  // Duas requisições juntas: a primeira a gravar vence, a outra lê a mesma.
  await sql`
    insert into config_servidor (chave, valor) values
      ('vapid_publica', ${novas.publicKey}), ('vapid_privada', ${novas.privateKey})
    on conflict (chave) do nothing`;
  return (await ler())!;
}

export type PayloadPush = { titulo: string; corpo: string; url: string };

/** A pessoa tem algum navegador ou app inscrito? */
export async function temAparelhoInscrito(sql: Sql, userId: string): Promise<boolean> {
  const l: { tem: boolean }[] = await sql`
    select exists (select 1 from push_assinaturas where user_id = ${userId})
        or exists (select 1 from push_aparelhos_app where user_id = ${userId}) as tem`;
  return l[0]?.tem ?? false;
}

/** Manda a notificação para todos os aparelhos da pessoa. Devolve quantos receberam. */
export async function enviarPush(sql: Sql, userId: string, payload: PayloadPush): Promise<number> {
  const [navegadores, apps] = await Promise.all([
    enviarParaNavegadores(sql, userId, payload),
    enviarParaApps(sql, userId, payload),
  ]);
  return navegadores + apps;
}

async function enviarParaApps(sql: Sql, userId: string, payload: PayloadPush): Promise<number> {
  const aparelhos: { token: string }[] = await sql`
    select token from push_aparelhos_app where user_id = ${userId}`;
  if (aparelhos.length === 0) return 0;
  const { contaFirebase, enviarFcm } = await import("./push-fcm.server");
  const conta = contaFirebase();
  if (!conta) {
    console.error("Push do app não enviado: FIREBASE_SERVICE_ACCOUNT ausente ou inválida.");
    return 0;
  }
  let entregues = 0;
  for (const { token } of aparelhos) {
    const r = await enviarFcm(conta, token, payload);
    if (r === "entregue") entregues++;
    else if (r === "invalido") await sql`delete from push_aparelhos_app where token = ${token}`;
  }
  return entregues;
}

async function enviarParaNavegadores(
  sql: Sql,
  userId: string,
  payload: PayloadPush,
): Promise<number> {
  const aparelhos: { id: string; endpoint: string; p256dh: string; auth: string }[] = await sql`
    select id, endpoint, p256dh, auth from push_assinaturas where user_id = ${userId}`;
  if (aparelhos.length === 0) return 0;
  const { publica, privada } = await chavesVapid(sql);
  let entregues = 0;
  for (const a of aparelhos) {
    try {
      await webpush.sendNotification(
        { endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } },
        JSON.stringify(payload),
        {
          vapidDetails: { subject: ASSUNTO, publicKey: publica, privateKey: privada },
          TTL: 60 * 60 * 12,
        },
      );
      entregues++;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      // Aparelho que desinstalou ou revogou a permissão: tira da lista.
      if (status === 404 || status === 410) {
        await sql`delete from push_assinaturas where id = ${a.id}`;
      } else {
        console.error("Falha no push", status ?? "", e instanceof Error ? e.message : e);
      }
    }
  }
  return entregues;
}

export { webpush };
