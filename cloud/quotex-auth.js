"use strict";

const BASE_URL = "https://qxbroker.com";
const MAX_REDIRECTS = 5;

class QuotexAuthError extends Error {
  constructor(code) {
    super(code);
    this.name = "QuotexAuthError";
    this.code = code;
  }
}

function csrfToken(html) {
  for (const tag of String(html).match(/<input\b[^>]*>/gi) || []) {
    if (!/\bname\s*=\s*["']_token["']/i.test(tag)) continue;
    return tag.match(/\bvalue\s*=\s*["']([^"']+)["']/i)?.[1] || "";
  }
  return "";
}

function settingsToken(html) {
  const match = String(html).match(/window\.settings\s*=\s*(\{[^\n]*\})\s*;/);
  if (!match) return "";
  try { return String(JSON.parse(match[1]).token || ""); } catch { return ""; }
}

function hasChallenge(html) {
  return /__cf_chl|cf-browser-verification|verifying you are human|executando verifica[cç][aã]o de seguran[cç]a/i.test(String(html));
}

async function loginQuotex({identifier, password, fetchImpl = fetch} = {}) {
  if (!identifier || !password) throw new QuotexAuthError("WAITING_CREDENTIALS");
  const cookies = new Map();
  const base = new URL(BASE_URL);
  const request = async (path, method = "GET", form = null, referer = "") => {
    let url = new URL(path, base);
    for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
      if (url.origin !== base.origin) throw new QuotexAuthError("LOGIN_REDIRECT_BLOCKED");
      const headers = {
        Accept: method === "GET" ? "text/html,application/json" : "text/html,application/json",
        "Accept-Language": "pt-BR,pt;q=0.8,en;q=0.5",
        "User-Agent": "NexusBinary-Quotex-Feed/1.0"
      };
      if (cookies.size) headers.Cookie = [...cookies].map(([key,value]) => `${key}=${value}`).join("; ");
      if (referer) headers.Referer = new URL(referer, base).href;
      if (method === "POST") {
        headers.Origin = base.origin;
        headers["Content-Type"] = "application/x-www-form-urlencoded";
      }
      let response;
      try {
        response = await fetchImpl(url.href, {
          method, headers, body: form ? new URLSearchParams(form).toString() : undefined,
          redirect: "manual", signal: AbortSignal.timeout(15000)
        });
      } catch {
        throw new QuotexAuthError("LOGIN_UNAVAILABLE");
      }
      const setCookies = typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie() : [response.headers.get("set-cookie")].filter(Boolean);
      for (const line of setCookies) {
        const match = String(line).match(/^\s*([^=;\s]+)=([^;]*)/);
        if (match) cookies.set(match[1],match[2]);
      }
      if ([301,302,303,307,308].includes(response.status)) {
        const location = response.headers.get("location");
        if (!location) throw new QuotexAuthError("LOGIN_LAYOUT_CHANGED");
        url = new URL(location,url);
        if (response.status === 303 || (method === "POST" && [301,302].includes(response.status))) {
          method = "GET"; form = null;
        }
        referer = base.href;
        continue;
      }
      const body = await response.text();
      if (body.length > 2_000_000) throw new QuotexAuthError("LOGIN_LAYOUT_CHANGED");
      if (response.headers.get("cf-mitigated") === "challenge" || hasChallenge(body))
        throw new QuotexAuthError("LOGIN_CHALLENGE");
      if (response.status === 403 || response.status === 429) throw new QuotexAuthError("LOGIN_CHALLENGE");
      return {body,status:response.status,url};
    }
    throw new QuotexAuthError("LOGIN_REDIRECT_BLOCKED");
  };

  const home = await request("/en");
  if (home.status !== 200) throw new QuotexAuthError("LOGIN_UNAVAILABLE");
  const form = await request("/en/sign-in/modal/");
  const token = csrfToken(form.body);
  if (form.status !== 200 || !token) throw new QuotexAuthError("LOGIN_LAYOUT_CHANGED");
  const signed = await request("/en/sign-in/", "POST", {
    _token:token,email:String(identifier).trim(),password:String(password),remember:"1"
  }, "/en/sign-in/modal/");
  if (/\bname\s*=\s*["']keep_code["']/i.test(signed.body))
    throw new QuotexAuthError("VERIFICATION_REQUIRED");
  if (signed.status !== 200) throw new QuotexAuthError("AUTH_FAILED");

  // The authenticated cabinet endpoint supplies the WebSocket session token.
  const digest = await request("/api/v1/cabinets/digest", "GET", null, "/en/trade");
  let ssid = "";
  if (digest.status === 200) {
    try { ssid = String(JSON.parse(digest.body)?.data?.token || ""); } catch {}
  }
  if (!ssid && signed.url.pathname.includes("/trade")) ssid = settingsToken(signed.body);
  if (!ssid) throw new QuotexAuthError(signed.url.pathname.includes("/trade") ? "LOGIN_LAYOUT_CHANGED" : "AUTH_FAILED");
  return {
    ssid,
    cookieHeader:[...cookies].map(([key,value])=>`${key}=${value}`).join("; "),
    origin:base.origin
  };
}

module.exports = { loginQuotex, QuotexAuthError, csrfToken, settingsToken };
