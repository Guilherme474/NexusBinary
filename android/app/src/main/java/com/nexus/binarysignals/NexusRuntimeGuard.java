package com.nexus.binarysignals;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.os.Build;
import android.os.Debug;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;

final class NexusRuntimeGuard {
    private static final String[] ROOT_PATHS = {
            "/system/app/Superuser.apk",
            "/sbin/su",
            "/system/bin/su",
            "/system/xbin/su",
            "/data/local/xbin/su",
            "/data/local/bin/su",
            "/system/sd/xbin/su",
            "/system/bin/failsafe/su",
            "/data/local/su",
            "/su/bin/su",
            "/sbin/magisk",
            "/data/adb/magisk",
            "/data/adb/modules"
    };

    private static final String[] HOOK_MARKERS = {
            "frida",
            "gum-js-loop",
            "gmain",
            "xposed",
            "lsposed",
            "substrate",
            "edxp",
            "riru",
            "zygisk"
    };

    private static final String[] HOOK_CLASSES = {
            "de.robv.android.xposed.XposedBridge",
            "de.robv.android.xposed.XC_MethodHook",
            "com.saurik.substrate.MS$2"
    };

    private NexusRuntimeGuard() {}

    static boolean isRuntimeTrusted(Context context) {
        return !isDebuggable(context)
                && !isDebuggerAttached()
                && !isRooted()
                && !hasHookFramework()
                && !hasSuspiciousMaps();
    }

    private static boolean isDebuggable(Context context) {
        try {
            return (context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        } catch (Exception ignored) {
            return true;
        }
    }

    private static boolean isDebuggerAttached() {
        if (Debug.isDebuggerConnected() || Debug.waitingForDebugger()) return true;
        try (BufferedReader br = new BufferedReader(new FileReader("/proc/self/status"))) {
            String line;
            while ((line = br.readLine()) != null) {
                if (line.startsWith("TracerPid:")) {
                    String value = line.substring("TracerPid:".length()).trim();
                    return !"0".equals(value);
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private static boolean isRooted() {
        String tags = Build.TAGS;
        if (tags != null && tags.contains("test-keys")) return true;
        for (String path : ROOT_PATHS) {
            try {
                if (new File(path).exists()) return true;
            } catch (Exception ignored) {
            }
        }
        return false;
    }

    private static boolean hasHookFramework() {
        ClassLoader loader = NexusRuntimeGuard.class.getClassLoader();
        for (String name : HOOK_CLASSES) {
            try {
                Class.forName(name, false, loader);
                return true;
            } catch (Throwable ignored) {
            }
        }
        return false;
    }

    private static boolean hasSuspiciousMaps() {
        try (BufferedReader br = new BufferedReader(new FileReader("/proc/self/maps"))) {
            String line;
            while ((line = br.readLine()) != null) {
                String lower = line.toLowerCase(java.util.Locale.US);
                for (String marker : HOOK_MARKERS) {
                    if (lower.contains(marker)) return true;
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }
}

