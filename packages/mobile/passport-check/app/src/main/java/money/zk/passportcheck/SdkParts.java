package money.zk.passportcheck;

import android.content.Context;
import id.zkpassport.sdk.NoirProver;
import id.zkpassport.sdk.UrlConnectionHttpClient;
import id.zkpassport.sdk.core.HttpClient;
import id.zkpassport.sdk.core.Prover;

/** The SDK's own network and prover, which are internal to its Kotlin. */
final class SdkParts {
    static final HttpClient http = UrlConnectionHttpClient.INSTANCE;

    static Prover prover(Context context) {
        return new NoirProver(context);
    }
}
