package com.curralonline.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.BitmapFactory;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

/**
 * Monta a notificação com a cara do Curral (logo, cor e aviso no topo da tela). O
 * servidor (push-fcm.server.ts) manda só os dados; se mandasse a notificação pronta, o
 * Android a mostraria sozinho com o app fechado, sem o logo colorido.
 */
public class NotificacaoService extends MessagingService {

    /**
     * O Android não deixa o app aumentar a importância de um canal que já existe: para
     * mudar o jeito de avisar, troque o id aqui e no AndroidManifest.xml.
     */
    static final String CANAL = "curral_avisos";
    private static final String CANAL_ANTIGO = "avisos";
    private static final String ETIQUETA = "curral-avisos";

    /** Importância alta: aparece no topo da tela e depois recolhe para a barra. */
    static void criarCanal(Context contexto) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager gerente = contexto.getSystemService(NotificationManager.class);
        NotificationChannel canal = new NotificationChannel(
            CANAL,
            "Avisos da fazenda",
            NotificationManager.IMPORTANCE_HIGH
        );
        canal.setDescription("Compromissos, vencimentos e partos do dia seguinte");
        canal.enableVibration(true);
        canal.enableLights(true);
        canal.setLightColor(ContextCompat.getColor(contexto, R.color.notificacao));
        canal.setLockscreenVisibility(NotificationCompat.VISIBILITY_PUBLIC);
        gerente.createNotificationChannel(canal);
        gerente.deleteNotificationChannel(CANAL_ANTIGO);
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage mensagem) {
        super.onMessageReceived(mensagem);
        Map<String, String> dados = mensagem.getData();
        if (dados.get("titulo") != null) mostrar(this, mensagem.getMessageId(), dados);
    }

    static void mostrar(Context contexto, String id, Map<String, String> dados) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(contexto, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) return;
        criarCanal(contexto);

        // Com estes extras o plugin de push avisa o site do toque (aoTocarNotificacao).
        Intent abrir = new Intent(contexto, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("google.message_id", id == null ? ETIQUETA : id)
            .putExtra("url", dados.get("url"));
        PendingIntent aoTocar = PendingIntent.getActivity(
            contexto,
            0,
            abrir,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        String corpo = dados.get("corpo");
        NotificationCompat.Builder aviso = new NotificationCompat.Builder(contexto, CANAL)
            .setSmallIcon(R.drawable.ic_notificacao)
            .setColor(ContextCompat.getColor(contexto, R.color.notificacao))
            .setLargeIcon(BitmapFactory.decodeResource(contexto.getResources(), R.drawable.notificacao_logo))
            .setContentTitle(dados.get("titulo"))
            .setContentText(corpo)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(corpo))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            // Android 7, que ainda não tem canais.
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setContentIntent(aoTocar);
        NotificationManagerCompat.from(contexto).notify(ETIQUETA, 0, aviso.build());
    }
}
