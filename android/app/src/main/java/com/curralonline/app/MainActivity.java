package com.curralonline.app;

import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    /** Em internet lenta, não prende o usuário na abertura além deste tempo. */
    private static final long LIMITE_ABERTURA_MS = 8000;

    /**
     * Botão voltar: fecha a janela aberta (se houver) ou volta uma tela. Nas telas
     * iniciais, ou sem internet, minimiza o app.
     */
    private static final String JS_VOLTAR =
        "(function () {" +
        "if (!navigator.onLine) return 'minimizar';" +
        "var s = '[data-state=open]';" +
        "if (document.querySelector('[role=dialog]' + s + ',[role=alertdialog]' + s + ',[role=menu]' + s + ',[role=listbox]' + s)) {" +
        "(document.activeElement || document.body).dispatchEvent(" +
        "new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));" +
        "return 'fechou'; }" +
        "return /^\\/(inicio|auth)?\\/?$/.test(location.pathname) ? 'minimizar' : 'voltar';" +
        "})()";

    /**
     * Cabeçalho some ao deslizar para baixo e volta ao deslizar para cima. O site faz o
     * mesmo em use-cabecalho-oculto.ts; isto cobre a versão publicada que ainda não tem
     * o recurso e não age quando ele existe (classe com "focus-visible"). Pode sair
     * depois que a app_android for para a main.
     */
    private static final String JS_CABECALHO =
        "(function () {" +
        "if (window.__cabecalhoApp) return; window.__cabecalhoApp = true;" +
        "var anterior = window.scrollY;" +
        "window.addEventListener('scroll', function () {" +
        "var h = document.querySelector('header.sticky');" +
        "if (!h || h.className.indexOf('focus-visible') >= 0) return;" +
        "var y = window.scrollY;" +
        "if (y <= 64) { h.style.transform = ''; anterior = y; return; }" +
        "if (Math.abs(y - anterior) < 8) return;" +
        "h.style.transition = 'transform 220ms cubic-bezier(0.22, 0.61, 0.36, 1)';" +
        "h.style.transform = y > anterior ? 'translateY(-100%)' : '';" +
        "anterior = y;" +
        "}, { passive: true });" +
        "})()";

    /**
     * Downloads: a WebView ignora o clique em links "blob:" (PDF, Excel, zip). Intercepta
     * o clique e entrega o arquivo ao ArquivosPlugin. O site novo já chama o plugin
     * direto (baixar-arquivo.ts); isto cobre a versão publicada que ainda não chama.
     * Pode sair depois que a app_android for para a main.
     */
    private static final String JS_ARQUIVOS =
        "(function () {" +
        "if (window.__arquivosApp || !window.Capacitor || !window.Capacitor.nativePromise) return;" +
        "window.__arquivosApp = true;" +
        "var clicar = HTMLAnchorElement.prototype.click;" +
        "HTMLAnchorElement.prototype.click = function () {" +
        "if (!this.download || this.href.indexOf('blob:') !== 0) return clicar.call(this);" +
        "var nome = this.download;" +
        // O fetch começa já: o site pode descartar o endereço logo depois do clique.
        "fetch(this.href).then(function (r) { return r.blob(); }).then(function (blob) {" +
        "return new Promise(function (ok, falha) {" +
        "var leitor = new FileReader();" +
        "leitor.onload = function () { ok({ nome: nome, tipo: blob.type, dados: String(leitor.result).split(',')[1] || '', avisar: true }); };" +
        "leitor.onerror = function () { falha(leitor.error); };" +
        "leitor.readAsDataURL(blob); }); })" +
        ".then(function (arquivo) { return window.Capacitor.nativePromise('Arquivos', 'salvar', arquivo); })" +
        ".catch(function (erro) { console.error('Download no app', erro); });" +
        "};" +
        "})()";

    private boolean paginaVisivel = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // O app carrega o site pela internet: segura a abertura até a página (ou a
        // tela "Sem internet") aparecer, para não mostrar uma tela em branco.
        SplashScreen abertura = SplashScreen.installSplashScreen(this);
        long limite = SystemClock.uptimeMillis() + LIMITE_ABERTURA_MS;
        abertura.setKeepOnScreenCondition(() -> !paginaVisivel && SystemClock.uptimeMillis() < limite);

        bridgeBuilder.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageCommitVisible(WebView view, String url) {
                    paginaVisivel = true;
                }

                @Override
                public void onPageLoaded(WebView view) {
                    view.evaluateJavascript(JS_CABECALHO, null);
                    view.evaluateJavascript(JS_ARQUIVOS, null);
                }
            }
        );

        registerPlugin(ArquivosPlugin.class);
        super.onCreate(savedInstanceState);
        NotificacaoService.criarCanal(this);

        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    voltar();
                }
            }
        );
    }

    private void voltar() {
        if (getBridge() == null) {
            finish();
            return;
        }
        WebView web = getBridge().getWebView();
        web.evaluateJavascript(JS_VOLTAR, resultado -> {
            if ("\"fechou\"".equals(resultado)) return;
            if ("\"voltar\"".equals(resultado) && web.canGoBack()) web.goBack();
            else moveTaskToBack(true);
        });
    }
}
