"use strict";

// Read-only probe. Never print response bodies, cookies, credentials or URLs.
const base = new URL("https://qxbroker.com");
const cookies = new Map();

async function inspect(step, path, userAgent = "NexusBinary-Quotex-Feed/1.0") {
  let url = new URL(path, base);
  for (let hop = 0; hop < 6; hop++) {
    if (url.origin !== base.origin) throw new Error("cross-origin redirect");
    const headers = {
      Accept: "text/html,application/json",
      "Accept-Language": "pt-BR,pt;q=0.8,en;q=0.5",
      "User-Agent": userAgent
    };
    if (cookies.size) headers.Cookie = [...cookies]
      .map(([key, value]) => `${key}=${value}`).join("; ");
    const response = await fetch(url.href, {
      headers, redirect: "manual", signal: AbortSignal.timeout(15000)
    });
    for (const line of response.headers.getSetCookie?.() || []) {
      const match = String(line).match(/^\s*([^=;\s]+)=([^;]*)/);
      if (match) cookies.set(match[1], match[2]);
    }
    const common = {
      step, hop, status: response.status,
      mitigated: response.headers.get("cf-mitigated") === "challenge",
      type: String(response.headers.get("content-type") || "").split(";")[0]
    };
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      const next = location ? new URL(location, url) : null;
      console.log("QUOTEX_PROBE " + JSON.stringify({
        ...common, redirectSameOrigin: next?.origin === base.origin
      }));
      if (!next || next.origin !== base.origin) return common;
      url = next;
      continue;
    }
    const body = await response.text();
    const result = {
      ...common, bytes: body.length,
      genericMarker: body.includes("challenge-platform"),
      interstitialMarker: /__cf_chl|cf-browser-verification|verifying you are human/i.test(body),
      csrfInput: /name\s*=\s*["']_token["']/i.test(body)
    };
    console.log("QUOTEX_PROBE " + JSON.stringify(result));
    return result;
  }
  throw new Error("too many redirects");
}

(async () => {
  const home = await inspect("home", "/en");
  if (home?.status === 200 && !home.mitigated)
    await inspect("sign-in-form", "/en/sign-in/modal/");
  cookies.clear();
  const browserUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
  const browserHome = await inspect("browser-home", "/en", browserUa);
  if (browserHome?.status === 200 && !browserHome.mitigated)
    await inspect("browser-sign-in-form", "/en/sign-in/modal/", browserUa);
})().catch(error => {
  console.log("QUOTEX_PROBE_ERROR " + error.name);
  process.exitCode = 1;
});
