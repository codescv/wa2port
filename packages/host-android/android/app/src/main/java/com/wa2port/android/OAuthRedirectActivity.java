package com.wa2port.android;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import androidx.annotation.Nullable;

/**
 * Transparent trampoline Activity receiving the Google OAuth 2.0 custom URI scheme callback
 * ({@code com.googleusercontent.apps.304560912778-cnl01d27bu8jrunpdf5rjfuj3blh9v9a:/oauth2redirect}).
 *
 * <p>Delivers the callback URI synchronously to {@link OAuthSessionBridge} without logging it.
 */
public class OAuthRedirectActivity extends Activity {
    static final String EXPECTED_SCHEME =
        "com.googleusercontent.apps.304560912778-cnl01d27bu8jrunpdf5rjfuj3blh9v9a";

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        handleRedirect(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleRedirect(intent);
    }

    private void handleRedirect(@Nullable Intent redirectIntent) {
        if (redirectIntent != null && redirectIntent.getData() != null) {
            String scheme = redirectIntent.getData().getScheme();
            String fullUri = redirectIntent.getDataString();
            boolean delivered = OAuthSessionBridge.deliver(fullUri);
            if (delivered || EXPECTED_SCHEME.equalsIgnoreCase(scheme)) {
                Intent returnToApp = new Intent(this, MainActivity.class);
                returnToApp.addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_ACTIVITY_CLEAR_TOP
                        | Intent.FLAG_ACTIVITY_SINGLE_TOP
                );
                startActivity(returnToApp);
            }
        }
        finish();
    }
}
