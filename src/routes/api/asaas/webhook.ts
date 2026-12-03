import { createFileRoute } from "@tanstack/react-router";

/**
 * Aviso (webhook) do Asaas sobre cobranças e assinaturas. Configure no painel
 * do Asaas → Integrações → Webhooks, com a URL
 * https://curralonline.com/api/asaas/webhook, o "Token de autenticação" igual
 * à variável ASAAS_WEBHOOK_TOKEN e os eventos de cobrança e de assinatura.
 *
 * O aviso só diz qual assinatura mudou; o status de verdade é lido da API do
 * Asaas antes de mexer no plano da fazenda.
 */
export const Route = createFileRoute("/api/asaas/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const responder = (status: number, corpo: unknown) =>
          new Response(JSON.stringify(corpo), {
            status,
            headers: { "content-type": "application/json" },
          });

        const { webhookAsaasAutentico, sincronizarAsaas } = await import("@/lib/asaas.server");
        const autenticidade = webhookAsaasAutentico(request.headers);
        if (autenticidade === "sem_token") {
          return responder(503, { ok: false, erro: "webhook não configurado" });
        }
        if (autenticidade === "invalido") {
          return responder(401, { ok: false, erro: "token inválido" });
        }

        const corpo = (await request.json().catch(() => ({}))) as {
          event?: string;
          payment?: { id?: string; subscription?: string | null };
          subscription?: { id?: string };
        };
        const assinaturaId = corpo.payment?.subscription ?? corpo.subscription?.id ?? null;
        // Cobranças avulsas (sem assinatura) não mudam plano.
        if (!assinaturaId) return responder(200, { ok: true, ignorado: true });

        try {
          const { conexao } = await import("@/lib/pg.server");
          const status = await sincronizarAsaas(await conexao(), assinaturaId);
          return responder(200, { ok: true, evento: corpo.event ?? null, status });
        } catch (erro) {
          // 500 faz o Asaas tentar de novo mais tarde.
          return responder(500, {
            ok: false,
            erro: erro instanceof Error ? erro.message : "erro",
          });
        }
      },
    },
  },
});
