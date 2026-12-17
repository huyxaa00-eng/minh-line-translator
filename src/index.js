const MAX_INPUT_CHARS = 4500;
const MAX_OUTPUT_CHARS = 4900;
const FETCH_TIMEOUT_MS = 8000;
const CACHE_TTL_SECONDS = 6 * 60 * 60;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return json({ status: "ok", service: "MINH LINE TRANSLATOR", version: "4.0.0" });
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ status: "healthy", timestamp: new Date().toISOString() });
    }
    if (url.pathname !== "/callback" || request.method !== "POST") {
      return new Response("Not Found", { status: 404 });
    }

    const secret = env.LINE_CHANNEL_SECRET;
    const accessToken = env.LINE_CHANNEL_ACCESS_TOKEN;
    if (!secret || !accessToken) {
      console.error("Missing required LINE secrets");
      return new Response("Worker configuration error", { status: 500 });
    }

    const rawBody = await request.text();
    if (rawBody.length > 1_000_000) return new Response("Payload too large", { status: 413 });

    const signature = request.headers.get("x-line-signature");
    if (!signature || !(await verifyLineSignature(rawBody, signature, secret))) {
      return new Response("Invalid signature", { status: 401 });
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }

    const events = Array.isArray(payload.events) ? payload.events : [];
    // LINE expects a quick webhook acknowledgement. Processing continues in Workers
    // background when the deployment supports ctx.waitUntil.
    const task = processEvents(events, env);
    if (ctx?.waitUntil) ctx.waitUntil(task);
    else await task;
    return new Response("OK");
  }
};

async function processEvents(events, env) {
  for (const event of events) {
    if (event.type !== "message" || event.message?.type !== "text" || !event.replyToken) continue;
    if (event.mode === "standby") continue;

    const original = String(event.message.text || "").trim();
    if (!original) continue;

    try {
      let translated;
      if (original.length > MAX_INPUT_CHARS) {
        translated = "Tin nhắn quá dài để dịch tự động (giới hạn " + MAX_INPUT_CHARS + " ký tự).";
      } else {
        translated = await translateToVietnamese(original, env);
      }
      await replyToLine(env.LINE_CHANNEL_ACCESS_TOKEN, event.replyToken, translated);
    } catch (error) {
      console.error("EVENT_PROCESS_ERROR", safeError(error));
      // If LINE itself rejected the token (401/403), a second reply using the
      // same token cannot work. Log clearly and avoid wasting the single-use token.
      if (/LINE reply HTTP (401|403)/.test(String(error?.message || error))) {
        console.error("LINE_TOKEN_INVALID_OR_REVOKED: refresh LINE_CHANNEL_ACCESS_TOKEN in Cloudflare Worker Secrets");
        continue;
      }
      await replyToLine(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        "Mình chưa dịch được tin nhắn này. Bạn vui lòng thử lại sau ít phút."
      ).catch(e => console.error("FALLBACK_REPLY_ERROR", safeError(e)));
    }
  }
}

async function translateToVietnamese(input, env) {
  const text = input.trim();
  if (!text) return "";

  const cacheKey = await sha256Hex("vi:v2:" + text);
  if (env.TRANSLATION_CACHE?.get) {
    try {
      const cached = await env.TRANSLATION_CACHE.get(cacheKey);
      if (cached) return cached;
    } catch (e) {
      console.warn("CACHE_READ_ERROR", safeError(e));
    }
  }

  const providers = [];
  // Official authenticated providers first. Public web endpoints are unstable and
  // may block Cloudflare Workers; keep them only as last-resort fallback.
  if (env.GOOGLE_TRANSLATE_API_KEY) {
    providers.push(["Google Cloud Translation Basic v2", () => googleCloudTranslate(text, env.GOOGLE_TRANSLATE_API_KEY)]);
  }
  if (env.DEEPL_AUTH_KEY) {
    providers.push(["DeepL API", () => deepLTranslate(text, env.DEEPL_AUTH_KEY)]);
  }
  if (env.LIBRETRANSLATE_URL) {
    providers.push(["LibreTranslate (configured instance)", () => libreTranslate(text, env.LIBRETRANSLATE_URL, env.LIBRETRANSLATE_API_KEY)]);
  }
  providers.push(
    ["Google Web Translate (unofficial)", () => googleWebTranslate(text)],
    ["Lingva public 1 (unofficial)", () => lingvaTranslate(text, "https://lingva.ml")],
    ["Lingva public 2 (unofficial)", () => lingvaTranslate(text, "https://translate.plausibility.cloud")],
    ["MyMemory (unofficial)", () => myMemoryTranslate(text)]
  );

  const errors = [];
  for (const [name, operation] of providers) {
    try {
      const result = cleanTranslation(await operation());
      if (!result) throw new Error("Empty translation");
      console.log("TRANSLATE_SUCCESS", JSON.stringify({ provider: name, chars: text.length }));
      if (env.TRANSLATION_CACHE?.put) {
        try {
          await env.TRANSLATION_CACHE.put(cacheKey, result, { expirationTtl: CACHE_TTL_SECONDS });
        } catch (e) {
          console.warn("CACHE_WRITE_ERROR", safeError(e));
        }
      }
      return result;
    } catch (error) {
      errors.push(name + ":" + safeError(error));
      console.warn("TRANSLATE_PROVIDER_FAILED", JSON.stringify({ provider: name, error: safeError(error) }));
    }
  }

  console.error("TRANSLATE_ALL_PROVIDERS_FAILED", errors.join(" | "));
  throw new Error("All translation providers failed");
}

async function libreTranslate(text, baseUrl, apiKey) {
  const endpoint = baseUrl.replace(/\\/+$/, "") + "/translate";
  const payload = { q: text, source: "auto", target: "vi", format: "text" };
  if (apiKey) payload.api_key = apiKey;
  const data = await fetchJson(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!data?.translatedText) throw new Error("LibreTranslate returned empty result");
  return data.translatedText;
}

async function googleWebTranslate(text) {
  const params = new URLSearchParams({ client: "gtx", sl: "auto", tl: "vi", dt: "t", q: text });
  const data = await fetchJson("https://translate.googleapis.com/translate_a/single?" + params);
  const result = (data?.[0] || []).map(part => part?.[0] || "").join("");
  if (!result) throw new Error("Google returned empty result");
  return result;
}

async function googleCloudTranslate(text, apiKey) {
  const data = await fetchJson("https://translation.googleapis.com/language/translate/v2?key=" + encodeURIComponent(apiKey), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ q: text, target: "vi", format: "text" })
  });
  const result = data?.data?.translations?.[0]?.translatedText;
  if (!result) throw new Error("Google Cloud returned empty result");
  return decodeHtml(result);
}

async function deepLTranslate(text, authKey) {
  const endpoint = authKey.endsWith(":fx")
    ? "https://api-free.deepl.com/v2/translate"
    : "https://api.deepl.com/v2/translate";
  const data = await fetchJson(endpoint, {
    method: "POST",
    headers: { "Authorization": "DeepL-Auth-Key " + authKey, "Content-Type": "application/json" },
    body: JSON.stringify({ text: [text], target_lang: "VI" })
  });
  const result = data?.translations?.[0]?.text;
  if (!result) throw new Error("DeepL returned empty result");
  return result;
}

async function lingvaTranslate(text, baseUrl) {
  const url = baseUrl + "/api/v1/auto/vi/" + encodeURIComponent(text);
  const data = await fetchJson(url, { headers: { "Accept": "application/json" } });
  if (!data?.translation) throw new Error("Lingva returned empty result");
  return data.translation;
}

async function myMemoryTranslate(text) {
  const params = new URLSearchParams({ q: text, langpair: "autodetect|vi" });
  const data = await fetchJson("https://api.mymemory.translated.net/get?" + params);
  const result = data?.responseData?.translatedText;
  if (!result || data?.responseStatus >= 400) {
    throw new Error("MyMemory status " + (data?.responseStatus || "unknown"));
  }
  return decodeHtml(result);
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("timeout"), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: { "User-Agent": "MinhLineTranslator/3.0", ...(options.headers || {}) }
    });
    const body = await response.text();
    if (!response.ok) {
      const retryAfter = response.headers.get("retry-after");
      throw new Error("HTTP " + response.status + (retryAfter ? " retry-after=" + retryAfter : "") + " " + body.replace(/\\s+/g, " ").slice(0, 300));
    }
    try {
      return JSON.parse(body);
    } catch {
      throw new Error("Invalid JSON response");
    }
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("Request timeout");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function replyToLine(token, replyToken, text) {
  const messages = splitLineText(String(text || "Không dịch được nội dung."));
  const response = await fetch("https://api.line.me/v2/bot/message/reply", {
    method: "POST",
    headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ replyToken, messages: messages.map(message => ({ type: "text", text: message })) })
  });

  if (!response.ok) {
    const detail = await response.text();
    console.error("LINE_REPLY_FAILED", JSON.stringify({ status: response.status, detail: detail.slice(0, 500) }));
    throw new Error("LINE reply HTTP " + response.status);
  }
  console.log("LINE_REPLY_SUCCESS");
}

function splitLineText(text) {
  const chunks = [];
  // LINE text message limit is 5000 characters; split conservatively by 4800.
  for (let i = 0; i < text.length; i += MAX_OUTPUT_CHARS) chunks.push(text.slice(i, i + MAX_OUTPUT_CHARS));
  return chunks.slice(0, 5);
}

async function verifyLineSignature(body, signature, secret) {
  try {
    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
    const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));
    // Constant-time compare for same-length signatures.
    if (expected.length !== signature.length) return false;
    let mismatch = 0;
    for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
    return mismatch === 0;
  } catch (error) {
    console.error("SIGNATURE_VERIFY_ERROR", safeError(error));
    return false;
  }
}

function cleanTranslation(value) {
  return String(value || "").replace(/\u0000/g, "").trim();
}

function decodeHtml(value) {
  return String(value)
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

function safeError(error) {
  return String(error?.message || error || "unknown").replace(/[\r\n]/g, " ").slice(0, 300);
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
