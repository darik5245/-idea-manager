/**
 * IDEA MANAGER AI — Cloudflare Workers AI (free daily allocation)
 * Required secret: IDEA_ACCESS_TOKEN
 * Required binding: AI
 */
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
function json(data, status=200, extra={}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}
function cors(origin, env) {
  const allowed = env.ALLOWED_ORIGIN || "https://darik5245.github.io";
  if (origin !== allowed) return null;
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-IDEA-ACCESS",
    "Vary": "Origin"
  };
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({
        ok: true,
        provider: "Cloudflare Workers AI",
        model: "@cf/zai-org/glm-4.7-flash",
        aiBinding: !!env.AI,
        accessTokenConfigured: !!env.IDEA_ACCESS_TOKEN
      });
    }
    const origin = request.headers.get("Origin") || "";
    const corsHeaders = cors(origin, env);
    if (!corsHeaders) return json({ error: "Origin is not allowed." }, 403);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
    if (url.pathname !== "/api/assistant" || request.method !== "POST")
      return json({ error: "Not found." }, 404, corsHeaders);
    if (!env.IDEA_ACCESS_TOKEN)
      return json({ error: "Worker access token is not configured." }, 503, corsHeaders);
    if (!env.AI || typeof env.AI.run !== "function")
      return json({ error: "Cloudflare Workers AI binding is missing. Check the AI binding in Worker settings." }, 503, corsHeaders);
    const supplied = request.headers.get("X-IDEA-ACCESS") || "";
    if (supplied.length < 20 || supplied !== env.IDEA_ACCESS_TOKEN)
      return json({ error: "Invalid access code." }, 401, corsHeaders);
    const length = Number(request.headers.get("Content-Length") || 0);
    if (length > 60000) return json({ error: "Request is too large." }, 413, corsHeaders);
    let body;
    try { body = await request.json(); } catch { return json({ error: "Invalid JSON." }, 400, corsHeaders); }
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const workspace = Array.isArray(body.workspace) ? body.workspace : [];
    if (!message || message.length > 5000) return json({ error: "Message must be 1–5000 characters." }, 400, corsHeaders);
    if (workspace.length > 300) return json({ error: "Too many projects." }, 400, corsHeaders);
    const compact = workspace.map(p => ({
      id: String(p.id ?? "").slice(0, 40),
      title: String(p.title ?? "").slice(0, 500),
      category: String(p.category ?? "").slice(0, 80),
      priority: String(p.priority ?? ""),
      status: String(p.status ?? ""),
      startDate: String(p.startDate ?? "").slice(0, 20),
      endDate: String(p.endDate ?? "").slice(0, 20),
      budget: Number(p.budget) || 0,
      tasks: Array.isArray(p.tasks) ? p.tasks.slice(0, 100).map(t => ({
        text: String(t.text ?? "").slice(0, 500), done: !!t.done
      })) : []
    }));
    const system = `Ты — IDEA AI, интеллектуальный менеджер личных проектов. Всегда отвечай на русском языке.
Анализируй только переданные данные; не выдумывай даты, бюджеты и факты. Если данных недостаточно — явно скажи.
Помогай приоритизировать проекты, находить риски сроков, разбивать цели на шаги и составлять реалистичные планы.
Считай проект завершённым только при status=done; задачу выполненной только при done=true.
Не утверждай, что изменил данные приложения: у тебя только режим анализа и рекомендаций. Предлагаемые изменения формулируй как план для подтверждения пользователем.
Будь конкретным: вывод, факты из данных, приоритетные действия и обоснованные сроки. Не повторяй весь список проектов без необходимости.`;
    try {
      const result = await env.AI.run("@cf/zai-org/glm-4.7-flash", {
        messages: [
          { role: "system", content: system },
          { role: "user", content: "Рабочее пространство (JSON):\n" + JSON.stringify(compact) + "\n\nЗапрос пользователя:\n" + message }
        ],
        max_tokens: 1200,
        temperature: 0.3
      });
      const reply = typeof result === "string" ? result :
        (result?.response || result?.choices?.[0]?.message?.content || result?.result?.response || "");
      if (!reply) return json({ error: "Cloudflare AI returned an empty response." }, 502, corsHeaders);
      return json({ reply, model: "@cf/zai-org/glm-4.7-flash", provider: "Cloudflare Workers AI" }, 200, corsHeaders);
    } catch (error) {
      const detail = String(error?.message || error || "Workers AI request failed.").slice(0, 500);
      return json({ error: detail }, 502, corsHeaders);
    }
  }
};
