package com.nexus.binarysignals;
import android.app.Activity;import android.os.Bundle;import android.net.Uri;import android.webkit.WebSettings;import android.webkit.WebView;import android.webkit.WebViewClient;
public final class MainActivity extends Activity{
 private static final String NEXUS_URL="https://nexusbinary-v2-staging-production.up.railway.app/";
 private WebView web;
 @Override public void onCreate(Bundle b){super.onCreate(b);web=new WebView(this);WebView.setWebContentsDebuggingEnabled(false);WebSettings s=web.getSettings();s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);s.setAllowFileAccess(false);s.setAllowContentAccess(false);s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);web.addJavascriptInterface(new NexusBridge(this),"NexusDevice");web.setWebViewClient(new WebViewClient(){@Override public boolean shouldOverrideUrlLoading(WebView v,String u){try{Uri x=Uri.parse(u);return !("https".equals(x.getScheme())&&"nexusbinary-v2-staging-production.up.railway.app".equals(x.getHost()));}catch(Exception e){return true;}}});setContentView(web);web.loadUrl(NEXUS_URL);new NexusUpdateManager(this).check();}
 @Override public void onBackPressed(){if(web!=null&&web.canGoBack())web.goBack();else super.onBackPressed();}
}

