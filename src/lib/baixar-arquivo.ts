import { Capacitor, registerPlugin } from "@capacitor/core";
import { toast } from "sonner";

type ArquivoNativo = { nome: string; tipo: string; dados: string };

/** Plugin do app Android (ArquivosPlugin.java). */
const Arquivos = registerPlugin<{
  salvar(arquivo: ArquivoNativo): Promise<{ salvo: boolean }>;
  compartilhar(arquivo: ArquivoNativo): Promise<void>;
}>("Arquivos");

/** A WebView do Android não baixa "blob:" nem tem navigator.share; lá quem entrega é o plugin. */
export function temArquivosNativo() {
  return Capacitor.isPluginAvailable("Arquivos");
}

function paraBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const leitor = new FileReader();
    leitor.onload = () => resolve(String(leitor.result).split(",")[1] ?? "");
    leitor.onerror = () => reject(leitor.error);
    leitor.readAsDataURL(blob);
  });
}

async function paraNativo(blob: Blob, nome: string): Promise<ArquivoNativo> {
  return { nome, tipo: blob.type, dados: await paraBase64(blob) };
}

/** No app, abre o "Salvar em" do celular; no navegador, inicia o download. */
export async function baixarArquivo(
  blob: Blob,
  nome: string,
): Promise<"iniciado" | "salvo" | "cancelado"> {
  if (temArquivosNativo()) {
    const { salvo } = await Arquivos.salvar(await paraNativo(blob, nome));
    if (!salvo) return "cancelado";
    toast.success("Arquivo salvo no celular.");
    return "salvo";
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = nome;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return "iniciado";
}

/** Folha de compartilhar do app (WhatsApp, e-mail...). Só com temArquivosNativo(). */
export async function compartilharArquivoNativo(blob: Blob, nome: string) {
  await Arquivos.compartilhar(await paraNativo(blob, nome));
}
