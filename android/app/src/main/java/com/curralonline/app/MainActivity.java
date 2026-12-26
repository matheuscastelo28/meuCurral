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
            }
        );

        registerPlugin(ArquivosPlugin.class);
        super.onCreate(savedInstanceState);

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
