package com.nexus.binarysignals;
import android.webkit.JavascriptInterface;
final class NexusBridge{@JavascriptInterface public String publicKey(){return DeviceIdentity.publicKey();}@JavascriptInterface public String sign(String value){return DeviceIdentity.sign(value);}}
