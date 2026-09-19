package com.nexus.binarysignals;

import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import java.io.PrintWriter;
import java.io.StringWriter;

/** Platform-only runner so the test APK does not depend on libraries shrunk by R8. */
public class ReleaseSmokeRunner extends Instrumentation {
    @Override public void onCreate(Bundle arguments) { super.onCreate(arguments); start(); }
    @Override public void onStart() {
        Bundle result = new Bundle();
        try {
            new ReleaseSmokeTest(this).signedReleaseLoadsOfficialPwaAndPreservesKey();
            result.putString("stream", "NEXUS_RELEASE_VALIDATED\n");
            finish(Activity.RESULT_OK, result);
        } catch (Throwable error) {
            StringWriter trace = new StringWriter();
            error.printStackTrace(new PrintWriter(trace));
            result.putString("stream", "NEXUS_RELEASE_FAILED\n" + trace);
            finish(Activity.RESULT_CANCELED, result);
        }
    }
}
