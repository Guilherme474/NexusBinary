package com.nexus.binarysignals;

import static org.junit.Assert.*;
import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

@RunWith(AndroidJUnit4.class)
public class ReleaseSmokeTest {
    private WebView findWebView(View view) {
        if (view instanceof WebView) return (WebView)view;
        if (view instanceof ViewGroup) {
            ViewGroup group=(ViewGroup)view;
            for(int i=0;i<group.getChildCount();i++){WebView w=findWebView(group.getChildAt(i));if(w!=null)return w;}
        }
        return null;
    }
    private String evaluate(WebView view,String script) throws Exception {
        CountDownLatch done=new CountDownLatch(1);AtomicReference<String> out=new AtomicReference<>();
        InstrumentationRegistry.getInstrumentation().runOnMainSync(()->view.evaluateJavascript(script,s->{out.set(s);done.countDown();}));
        assertTrue("WebView response",done.await(20,TimeUnit.SECONDS));return out.get();
    }
    @Test public void signedReleaseLoadsOfficialPwaAndPreservesKey() throws Exception {
        Instrumentation instrumentation=InstrumentationRegistry.getInstrumentation();
        Context context=instrumentation.getTargetContext();
        Intent launch=context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        assertNotNull(launch);launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Activity activity=instrumentation.startActivitySync(launch);
        AtomicReference<WebView> holder=new AtomicReference<>();
        instrumentation.runOnMainSync(()->holder.set(findWebView(activity.getWindow().getDecorView())));
        WebView view=holder.get();assertNotNull("release activity must remain open",view);
        String condition="Boolean(location.origin==='https://nexusbinary.up.railway.app' && window.NEXUS_WEB_VERSION && window.NexusAndroid && document.querySelector('#historyList') && window.NexusAppResume)";
        long end=SystemClock.elapsedRealtime()+90000;
        while(SystemClock.elapsedRealtime()<end&&!"true".equals(evaluate(view,condition)))SystemClock.sleep(750);
        assertEquals("official site and its web bridge loaded","true",evaluate(view,condition));
        assertEquals("market selectors","[\"REGULAR\",\"OTC\"]",evaluate(view,"Array.from(document.querySelectorAll('[data-market-mode]')).map(x=>x.dataset.marketMode)"));
        assertEquals("timeframe selectors","[\"M1\",\"M5\"]",evaluate(view,"Array.from(document.querySelectorAll('[data-strategy-tf]')).map(x=>x.dataset.strategyTf)"));
        assertEquals("recovery selectors","[\"NONE\",\"G1\",\"G2\"]",evaluate(view,"Array.from(document.querySelectorAll('[data-recovery]')).map(x=>x.dataset.recovery)"));
        assertEquals("official history transport","true",evaluate(view,"NexusAndroid.requestCloudHistoryPage.toString().includes('history(offset,limit,tf,rec,market,date)')"));
        assertEquals("login required","true",evaluate(view,"Boolean(document.querySelector('input[type=password]'))"));
        assertEquals("no legacy bridge","true",evaluate(view,"typeof NexusAndroid.connectIqOption==='function' && NexusAndroid.connectIqOption.toString().replace(/\\s/g,'').includes('{}')"));
        NexusDeviceIdentity before=new NexusDeviceIdentity(context);
        String key=before.publicKeyBase64(),id=before.deviceId(),challenge="NEXUS_RELEASE_SMOKE_2026_09_19";
        byte[] pub=android.util.Base64.decode(key,android.util.Base64.DEFAULT);
        Signature verify=Signature.getInstance("SHA256withECDSA");
        verify.initVerify(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(pub)));
        verify.update(challenge.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        assertTrue("native device key signs valid challenges",verify.verify(android.util.Base64.decode(before.sign(challenge),android.util.Base64.DEFAULT)));
        File dir=context.getExternalFilesDir("validation");assertNotNull(dir);dir.mkdirs();
        Bitmap screenshot=instrumentation.getUiAutomation().takeScreenshot();
        try(FileOutputStream out=new FileOutputStream(new File(dir,"official-login.png"))){screenshot.compress(Bitmap.CompressFormat.PNG,100,out);}
        instrumentation.runOnMainSync(activity::recreate);
        NexusDeviceIdentity after=new NexusDeviceIdentity(context);
        assertEquals("device key stable after recreation",key,after.publicKeyBase64());
        assertEquals(id,after.deviceId());
        try(FileOutputStream out=new FileOutputStream(new File(dir,"release-smoke.json"))){
            JSONObject report=new JSONObject().put("version","6.7.69").put("officialPwaLoaded",true).put("marketRecoverySelectors",true).put("deviceKeySignature",true).put("deviceKeyStable",true).put("authenticatedCloudValidation",false);
            out.write(report.toString(2).getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
    }
}
