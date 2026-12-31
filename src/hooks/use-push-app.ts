import { useEffect } from "react";
import { useRouter } from "@tanstack/react-router";
import { db } from "@/lib/local-db";
import {
  aoTocarNotificacao,
  appTemPush,
  avisosDesligadosNoApp,
  guardarTokenAparelho,
  pedirPermissaoDoApp,
  permissaoDoApp,
  registrarNoFirebase,
} from "@/lib/push-app";

/** Registra o aparelho no Firebase e guarda o token na conta. Devolve o erro, se houver. */
export async function cadastrarAparelhoDoApp(): Promise<string | null> {
  const aparelho = await registrarNoFirebase();
  const { error } = await db.push.salvarAparelho(aparelho);
  if (error) return error.message;
  guardarTokenAparelho(aparelho);
  return null;
}

/**
 * Ao abrir o app Android com a conta conectada: pede a permissão na primeira
 * vez, mantém o token em dia (o Firebase troca de tempos em tempos) e leva para
 * a tela certa quando a pessoa toca na notificação. Fora do app não faz nada.
 */
export function usePushApp(userId: string) {
  const router = useRouter();

  useEffect(() => {
    if (!appTemPush()) return;
    return aoTocarNotificacao((caminho) => router.history.push(caminho));
  }, [router]);

  useEffect(() => {
    if (!appTemPush() || avisosDesligadosNoApp()) return;
    void (async () => {
      const { data } = await db.push.status();
      if (!data?.liberado) return;
      let permissao = await permissaoDoApp();
      if (permissao === "prompt") permissao = await pedirPermissaoDoApp();
      if (permissao === "granted") await cadastrarAparelhoDoApp();
    })().catch((e) => console.error("Notificações do app", e));
  }, [userId]);
}
