/**
 * Notificações do app Android, pelo Firebase Cloud Messaging (API HTTP v1). A
 * chave da conta de serviço fica só na variável de ambiente
 * FIREBASE_SERVICE_ACCOUNT (o JSON inteiro que o Firebase gera).
 */
import { createSign } from "node:crypto";
import type { PayloadPush } from "./push.server";

type ContaServico = { project_id: string; client_email: string; private_key: string };

/** Sem a variável, ou com ela inválida, devolve null (e o motivo vai para o log). */
export function contaFirebase(): ContaServico | null {
  const bruto = process.env["FIREBASE_SERVICE_ACCOUNT"]?.trim();
  if (!bruto) return null;
  try {
    const c = JSON.parse(bruto) as Partial<ContaServico>;
    if (c.project_id && c.client_email && c.private_key) {
      return {
        project_id: c.project_id,
        client_email: c.client_email,
        // Colada com as quebras de linha escapadas duas vezes.
        private_key: c.private_key.replace(/\\n/g, "\n"),
      };
    }
  } catch {
    // Não registra o erro do JSON.parse: a mensagem pode trazer um pedaço da chave.
  }
  console.error("FIREBASE_SERVICE_ACCOUNT inválida: cole o JSON inteiro da conta de serviço.");
  return null;
}

let tokenCache: { conta: string; token: string; expira: number } | null = null;

/** Troca a chave da conta de serviço por um token de acesso (vale 1 hora). */
async function tokenDeAcesso(conta: ContaServico): Promise<string> {
  const agora = Math.floor(Date.now() / 1000);
  if (tokenCache?.conta === conta.client_email && tokenCache.expira > agora + 60) {
    return tokenCache.token;
  }
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const corpo = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: conta.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: agora,
    exp: agora + 3600,
  })}`;
  const assinatura = createSign("RSA-SHA256").update(corpo).sign(conta.private_key, "base64url");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${corpo}.${assinatura}`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const d = (await r.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (!r.ok || !d.access_token) {
    throw new Error(`Firebase recusou a conta de serviço (${r.status} ${d.error ?? ""})`);
  }
  tokenCache = {
    conta: conta.client_email,
    token: d.access_token,
    expira: agora + (d.expires_in ?? 3600),
  };
  return d.access_token;
}

/** "invalido": o app foi desinstalado ou o token trocou; pode apagar o aparelho. */
export type ResultadoFcm =
  { situacao: "entregue" | "invalido" } | { situacao: "falha"; codigo: string };

export async function enviarFcm(
  conta: ContaServico,
  aparelho: string,
  payload: PayloadPush,
): Promise<ResultadoFcm> {
  try {
    const r = await fetch(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(conta.project_id)}/messages:send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await tokenDeAcesso(conta)}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          message: {
            token: aparelho,
            // Só dados: quem desenha o aviso é o app (NotificacaoService.java).
            data: { titulo: payload.titulo, corpo: payload.corpo, url: payload.url },
            android: { priority: "HIGH", ttl: "43200s" },
          },
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (r.ok) return { situacao: "entregue" };
    const d = (await r.json().catch(() => null)) as {
      error?: {
        status?: string;
        message?: string;
        details?: { errorCode?: string; reason?: string }[];
      };
    } | null;
    // errorCode é do Firebase (aparelho); reason é do Google Cloud (API
    // desativada, conta sem permissão).
    const detalhes = d?.error?.details ?? [];
    const codigo =
      detalhes.find((x) => x.errorCode)?.errorCode ??
      detalhes.find((x) => x.reason)?.reason ??
      d?.error?.status ??
      `HTTP_${r.status}`;
    // Só UNREGISTERED: um 404 sem esse código é projeto errado, e aí apagar os
    // aparelhos perderia todo mundo.
    if (codigo === "UNREGISTERED") return { situacao: "invalido" };
    console.error("Falha no push do app", r.status, codigo, d?.error?.message ?? "");
    return { situacao: "falha", codigo };
  } catch (e) {
    console.error("Falha no push do app", e instanceof Error ? e.message : e);
  }
  return { situacao: "falha", codigo: "SEM_RESPOSTA" };
}
