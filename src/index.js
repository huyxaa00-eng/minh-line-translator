
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("MINH LINE TRANSLATOR RUNNING");
    }

    if (url.pathname !== "/callback" || request.method !== "POST") {
      return new Response("Not Found", { status: 404 });
    }

    const body = await request.text();
    const signature = request.headers.get("x-line-signature");

    if (
      !signature ||
      !env.LINE_CHANNEL_SECRET ||
      !env.LINE_CHANNEL_ACCESS_TOKEN
    ) {
      return new Response("Missing LINE configuration/signature", {
        status: 401
      });
    }

    // Verify LINE webhook HMAC-SHA256 signature
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(env.LINE_CHANNEL_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );

    const mac = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(body)
    );

    const expected = btoa(
      String.fromCharCode(...new Uint8Array(mac))
    );

    if (signature !== expected) {
      return new Response("Invalid signature", { status: 401 });
    }

    let payload;

    try {
      payload = JSON.parse(body);
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }

    for (const event of payload.events || []) {
      if (
        event.type !== "message" ||
        event.message?.type !== "text" ||
        !event.replyToken
      ) {
        continue;
      }

      try {
        const translated = await translateToVietnamese(
          event.message.text
        );

        await replyToLine(
          env.LINE_CHANNEL_ACCESS_TOKEN,
          event.replyToken,
          translated
        );
      } catch (error) {
        console.error("Translate/reply error:", error);
      }
    }

    return new Response("OK");
  }
};

async function translateToVietnamese(text) {
  const params = new URLSearchParams({
    client: "gtx",
    sl: "auto",
    tl: "vi",
    dt: "t",
    q: text
  });

  const response = await fetch(
    "https://translate.googleapis.com/translate_a/single?" +
    params
  );

  if (!response.ok) {
    throw new Error("Translation HTTP " + response.status);
  }

  const data = await response.json();

  return (data[0] || [])
    .map(part => part[0] || "")
    .join("") || "Không dịch được nội dung.";
}

async function replyToLine(token, replyToken, text) {
  const response = await fetch(
    "https://api.line.me/v2/bot/message/reply",
    {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        replyToken,
        messages: [
          {
            type: "text",
            text: text.slice(0, 5000)
          }
        ]
      })
    }
  );

  if (!response.ok) {
    console.error(
      "LINE reply failed:",
      response.status,
      await response.text()
    );
  }
}
