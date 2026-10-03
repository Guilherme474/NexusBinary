package com.nexus.binarysignals;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.view.accessibility.AccessibilityNodeInfo;
import android.webkit.WebView;
import android.webkit.WebChromeClient;
import android.webkit.ConsoleMessage;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

public class ReleaseSmokeTest {
    private final Instrumentation instrumentation;
    ReleaseSmokeTest(Instrumentation instrumentation) { this.instrumentation = instrumentation; }
    private static void assertTrue(String message, boolean value) { if (!value) throw new AssertionError(message); }
    private static void assertNotNull(Object value) { assertNotNull("not null", value); }
    private static void assertNotNull(String message, Object value) { if (value == null) throw new AssertionError(message); }
    private static void assertEquals(Object expected, Object actual) { assertEquals("equal", expected, actual); }
    private static void assertEquals(String message, Object expected, Object actual) {
        if (!java.util.Objects.equals(expected, actual)) throw new AssertionError(message + ": expected=" + expected + ", actual=" + actual);
    }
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
        instrumentation.runOnMainSync(()->view.evaluateJavascript(script,s->{out.set(s);done.countDown();}));
        assertTrue("WebView response",done.await(20,TimeUnit.SECONDS));return out.get();
    }
    private void prepareScreenshot(WebView view) throws Exception {
        // A stock-image Launcher ANR can cover a healthy app. Dismiss only that
        // specific system dialog; an ANR from NEXUS must remain a test failure.
        AccessibilityNodeInfo root=instrumentation.getUiAutomation().getRootInActiveWindow();
        if(root!=null&&!root.findAccessibilityNodeInfosByText("Pixel Launcher isn't responding").isEmpty()) {
            java.util.List<AccessibilityNodeInfo> wait=root.findAccessibilityNodeInfosByViewId("android:id/aerr_wait");
            assertTrue("dismiss stock launcher dialog",!wait.isEmpty()&&wait.get(0).performAction(AccessibilityNodeInfo.ACTION_CLICK));
            SystemClock.sleep(750);
        }
        CountDownLatch rendered=new CountDownLatch(1);
        instrumentation.runOnMainSync(()->view.postVisualStateCallback(1,new WebView.VisualStateCallback(){
            @Override public void onComplete(long requestId){rendered.countDown();}
        }));
        assertTrue("WebView rendered its frame",rendered.await(30,TimeUnit.SECONDS));
        SystemClock.sleep(500);
    }
    private void capture(Context context, WebView view, String name) throws Exception {
        prepareScreenshot(view);
        File dir=context.getExternalFilesDir("validation");assertNotNull(dir);dir.mkdirs();
        String state=evaluate(view,"JSON.stringify({href:location.href,ready:document.readyState,version:window.NEXUS_WEB_VERSION||null,bridge:typeof window.NexusAndroid,nativeTransport:typeof window.NexusNativeTransport,resume:typeof window.NexusAppResume,firebase:typeof window.firebase,history:!!document.querySelector('#historyList'),scripts:Array.from(document.scripts).map(x=>x.src),body:document.body?.innerText.slice(0,3000),resources:performance.getEntriesByType('resource').map(x=>({name:x.name,duration:x.duration,bytes:x.transferSize}))})");
        try(FileOutputStream out=new FileOutputStream(new File(dir,name+".json"))){out.write(state.getBytes(java.nio.charset.StandardCharsets.UTF_8));}
        Bitmap screenshot=instrumentation.getUiAutomation().takeScreenshot();
        if(screenshot!=null)try(FileOutputStream out=new FileOutputStream(new File(dir,name+".png"))){screenshot.compress(Bitmap.CompressFormat.PNG,100,out);}
    }
    public void signedReleaseLoadsOfficialPwaAndPreservesKey() throws Exception {
        Context context=instrumentation.getTargetContext();
        // A cold emulator may report boot complete before DNS/network is ready.
        long networkDeadline=SystemClock.elapsedRealtime()+90000;
        boolean reachable=false;
        while(!reachable&&SystemClock.elapsedRealtime()<networkDeadline) {
            java.net.HttpURLConnection connection=null;
            try {
                connection=(java.net.HttpURLConnection)new java.net.URL("https://nexusbinary.up.railway.app/ready").openConnection();
                connection.setConnectTimeout(5000);connection.setReadTimeout(5000);
                reachable=connection.getResponseCode()==200;
            } catch(java.io.IOException ignored) {
            } finally {if(connection!=null)connection.disconnect();}
            if(!reachable)SystemClock.sleep(1500);
        }
        assertTrue("emulator network can reach official site",reachable);
        Intent launch=context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        assertNotNull(launch);launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Activity activity=instrumentation.startActivitySync(launch);
        AtomicReference<WebView> holder=new AtomicReference<>();
        instrumentation.runOnMainSync(()->holder.set(findWebView(activity.getWindow().getDecorView())));
        WebView view=holder.get();assertNotNull("release activity must remain open",view);
        instrumentation.runOnMainSync(()->view.setWebChromeClient(new WebChromeClient(){
            @Override public boolean onConsoleMessage(ConsoleMessage message) {
                android.util.Log.i("NexusReleaseTest",message.messageLevel()+": "+message.message()+" at "+message.sourceId()+":"+message.lineNumber());
                return true;
            }
        }));
        // The frozen site's version marker is not reliably assigned before its
        // Firebase bootstrap. Assert its working UI, bridge and initialized auth.
        String condition="Boolean(location.origin==='https://nexusbinary.up.railway.app' && document.readyState==='complete' && window.NexusAndroid && document.querySelector('#historyList') && window.NexusAppResume && window.firebase?.apps?.length && typeof window.accessLogin==='function' && !document.querySelector('.access-gate.auth-pending'))";
        long loadStartedAt=SystemClock.elapsedRealtime();
        // Google Play setup competes with WebView on a newly booted CI image.
        // Keep the same readiness assertion and report elapsed cold-start time.
        long end=loadStartedAt+240000;
        while(SystemClock.elapsedRealtime()<end&&!"true".equals(evaluate(view,condition)))SystemClock.sleep(750);
        capture(context,view,"loaded-page");
        assertEquals("official site and its web bridge loaded","true",evaluate(view,condition));
        instrumentation.runOnMainSync(()->{
            int[] position=new int[2];view.getLocationOnScreen(position);
            android.view.WindowInsets insets=activity.getWindow().getDecorView().getRootWindowInsets();
            assertTrue("web content below status bar",position[1]>=insets.getSystemWindowInsetTop());
            assertTrue("web content above navigation bar",position[1]+view.getHeight()<=activity.getWindow().getDecorView().getHeight()-insets.getSystemWindowInsetBottom());
        });
        assertEquals("market selectors","[\"REGULAR\",\"OTC\"]",evaluate(view,"Array.from(document.querySelectorAll('[data-market-mode]')).map(x=>x.dataset.marketMode)"));
        assertEquals("timeframe selectors","[\"M1\",\"M5\"]",evaluate(view,"Array.from(document.querySelectorAll('[data-strategy-tf]')).map(x=>x.dataset.strategyTf)"));
        assertEquals("recovery selectors","[\"NONE\",\"G1\",\"G2\"]",evaluate(view,"Array.from(document.querySelectorAll('[data-recovery]')).map(x=>x.dataset.recovery)"));
        assertEquals("official history transport","true",evaluate(view,"NexusAndroid.requestCloudHistoryPage.toString().includes('history(offset,limit,tf,rec,market,date)')"));
        assertEquals("login required","true",evaluate(view,"Boolean(document.querySelector('input[type=password]'))"));
        assertEquals("no legacy bridge","true",evaluate(view,"typeof NexusAndroid.connectIqOption==='function' && NexusAndroid.connectIqOption.toString().replace(/\\s/g,'').includes('{}')"));
        NexusDeviceIdentity before=new NexusDeviceIdentity(context);
        evaluate(view,"window.__nativeIdentityTest=null;window.__nativeTestListener=NexusNativeTransport.onmessage;NexusNativeTransport.onmessage=function(e){const p=JSON.parse(e.data);if(p.id===990001){window.__nativeIdentityTest=p;NexusNativeTransport.onmessage=window.__nativeTestListener;}else{window.__nativeTestListener(e)}};NexusNativeTransport.postMessage(JSON.stringify({id:990001,method:'identity',args:{}}));");
        long nativeEnd=SystemClock.elapsedRealtime()+20000;
        while(SystemClock.elapsedRealtime()<nativeEnd&&!"true".equals(evaluate(view,"Boolean(window.__nativeIdentityTest&&window.__nativeIdentityTest.ok)")))SystemClock.sleep(100);
        assertEquals("native messaging works in release","true",evaluate(view,"Boolean(window.__nativeIdentityTest&&window.__nativeIdentityTest.ok)"));
        String key=before.publicKeyBase64(),id=before.deviceId(),challenge="NEXUS_RELEASE_SMOKE_2026_09_19";
        byte[] pub=android.util.Base64.decode(key,android.util.Base64.DEFAULT);
        Signature verify=Signature.getInstance("SHA256withECDSA");
        verify.initVerify(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(pub)));
        verify.update(challenge.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        assertTrue("native device key signs valid challenges",verify.verify(android.util.Base64.decode(before.sign(challenge),android.util.Base64.DEFAULT)));
        File dir=context.getExternalFilesDir("validation");assertNotNull(dir);dir.mkdirs();
        prepareScreenshot(view);
        Bitmap screenshot=instrumentation.getUiAutomation().takeScreenshot();
        try(FileOutputStream out=new FileOutputStream(new File(dir,"official-login.png"))){screenshot.compress(Bitmap.CompressFormat.PNG,100,out);}
        instrumentation.runOnMainSync(activity::recreate);
        NexusDeviceIdentity after=new NexusDeviceIdentity(context);
        assertEquals("device key stable after recreation",key,after.publicKeyBase64());
        assertEquals(id,after.deviceId());
        try(FileOutputStream out=new FileOutputStream(new File(dir,"release-smoke.json"))){
            JSONObject report=new JSONObject().put("version","6.7.71").put("coldStartMillis",SystemClock.elapsedRealtime()-loadStartedAt).put("officialPwaLoaded",true).put("marketTimeframeRecoverySelectors",true).put("nativeMessaging",true).put("deviceKeySignature",true).put("deviceKeyStable",true).put("authenticatedCloudValidation",false);
            out.write(report.toString(2).getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
    }
}

