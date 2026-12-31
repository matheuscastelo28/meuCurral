import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { Capacitor } from "@capacitor/core";
import { WifiOff } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";

function assinar(avisar: () => void) {
  window.addEventListener("online", avisar);
  window.addEventListener("offline", avisar);
  return () => {
    window.removeEventListener("online", avisar);
    window.removeEventListener("offline", avisar);
  };
}

const semInternet = () => Capacitor.isNativePlatform() && !navigator.onLine;

/**
 * Queda de sinal com o app já aberto. Fica por cima da tela atual, sem recarregar,
 * para não perder o que estava sendo preenchido. A falha ao ABRIR o app é tratada
 * por public/offline.html.
 */
export function AvisoSemInternet() {
  const offline = useSyncExternalStore(assinar, semInternet, () => false);
  const [tentou, setTentou] = useState(false);

  return (
    <AlertDialog.Root open={offline} onOpenChange={() => setTentou(false)}>
      <AlertDialog.Portal>
        <AlertDialog.Content
          onEscapeKeyDown={(e) => e.preventDefault()}
          className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-background px-6 text-center"
        >
          <WifiOff className="size-14 text-muted-foreground" aria-hidden />
          <AlertDialog.Title className="mt-6 text-xl font-semibold text-foreground">
            Sem internet
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-2 max-w-xs text-sm text-muted-foreground">
            Verifique o Wi-Fi ou os dados móveis do celular. O que está na tela continua aqui.
          </AlertDialog.Description>
          <Button
            className="mt-6 h-12 w-full max-w-xs"
            onClick={() => {
              // Se o sinal voltou sem o evento "online", avisa quem está escutando.
              if (navigator.onLine) window.dispatchEvent(new Event("online"));
              else setTentou(true);
            }}
          >
            Tentar de novo
          </Button>
          <p role="status" className="mt-3 min-h-5 text-sm text-muted-foreground">
            {tentou ? "Ainda sem sinal." : ""}
          </p>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
