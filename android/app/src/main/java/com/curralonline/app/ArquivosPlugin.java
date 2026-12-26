package com.curralonline.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.widget.Toast;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Entrega os arquivos gerados pelo sistema (PDF, Excel, zip): a WebView do Android
 * não baixa "blob:" nem tem navigator.share. Usado por src/lib/baixar-arquivo.ts.
 */
@CapacitorPlugin(name = "Arquivos")
public class ArquivosPlugin extends Plugin {

    @PluginMethod
    public void salvar(PluginCall call) {
        try {
            File temporario = gravarTemporario(call);
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(tipo(call))
                .putExtra(Intent.EXTRA_TITLE, temporario.getName());
            startActivityForResult(call, intent, "aoEscolherLocal");
        } catch (Exception erro) {
            avisar(call, "Não foi possível salvar o arquivo.");
            call.reject("Não foi possível salvar o arquivo.", erro);
        }
    }

    @ActivityCallback
    private void aoEscolherLocal(PluginCall call, ActivityResult resultado) {
        if (call == null) return;
        Intent dados = resultado.getData();
        Uri destino = dados == null ? null : dados.getData();
        if (resultado.getResultCode() != Activity.RESULT_OK || destino == null) {
            call.resolve(new JSObject().put("salvo", false));
            return;
        }
        try (
            InputStream entrada = new FileInputStream(new File(call.getString("temporario")));
            OutputStream saida = getContext().getContentResolver().openOutputStream(destino, "wt")
        ) {
            byte[] bloco = new byte[64 * 1024];
            int lidos;
            while ((lidos = entrada.read(bloco)) > 0) saida.write(bloco, 0, lidos);
            avisar(call, "Arquivo salvo no celular.");
            call.resolve(new JSObject().put("salvo", true));
        } catch (Exception erro) {
            avisar(call, "Não foi possível salvar o arquivo.");
            call.reject("Não foi possível salvar o arquivo.", erro);
        }
    }

    @PluginMethod
    public void compartilhar(PluginCall call) {
        try {
            File arquivo = gravarTemporario(call);
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", arquivo);
            Intent envio = new Intent(Intent.ACTION_SEND)
                .setType(tipo(call))
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            envio.setClipData(ClipData.newRawUri(arquivo.getName(), uri));
            getActivity().startActivity(Intent.createChooser(envio, null));
            call.resolve();
        } catch (Exception erro) {
            call.reject("Não foi possível compartilhar o arquivo.", erro);
        }
    }

    /** Aviso do próprio Android, só quando a página pede (o site novo mostra o dele). */
    private void avisar(PluginCall call, String texto) {
        if (!Boolean.TRUE.equals(call.getBoolean("avisar", false))) return;
        getActivity().runOnUiThread(() -> Toast.makeText(getContext(), texto, Toast.LENGTH_LONG).show());
    }

    private static String tipo(PluginCall call) {
        String tipo = call.getString("tipo", "");
        return tipo.isEmpty() ? "application/octet-stream" : tipo;
    }

    /** Guarda só o arquivo mais recente no cache; os anteriores são apagados. */
    private File gravarTemporario(PluginCall call) throws IOException {
        String nome = call.getString("nome", "arquivo").replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "-");
        byte[] bytes = Base64.decode(call.getString("dados", ""), Base64.DEFAULT);
        File pasta = new File(getContext().getCacheDir(), "arquivos");
        if (!pasta.isDirectory() && !pasta.mkdirs()) throw new IOException("cache indisponível");
        File[] antigos = pasta.listFiles();
        if (antigos != null) for (File antigo : antigos) antigo.delete();
        File arquivo = new File(pasta, nome);
        try (OutputStream saida = new FileOutputStream(arquivo)) {
            saida.write(bytes);
        }
        // O Android guarda os dados da chamada quando o app vai para segundo plano, com
        // limite de ~1 MB: o conteúdo não pode ficar ali, só o caminho.
        call.getData().remove("dados");
        call.getData().put("temporario", arquivo.getAbsolutePath());
        return arquivo;
    }
}
