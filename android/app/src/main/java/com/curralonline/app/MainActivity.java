package com.curralonline.app;

import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    /** Em internet lenta, não prende o usuário na abertura além deste tempo. */
    private static final long LIMITE_ABERTURA_MS = 8000;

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

        super.onCreate(savedInstanceState);
    }
}
