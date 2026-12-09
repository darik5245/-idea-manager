/**
 * IDEA MANAGER AI — Cloudflare Worker
 * Secrets required: OPENAI_API_KEY, IDEA_ACCESS_TOKEN
 * Optional vars: OPENAI_MODEL (defaults to gpt-6.2-astra), ALLOWED_ORIGIN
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
    const origin = request.headers.get("Origin") || "";
    const corsHeaders = cors(origin, env);
    if (!corsHeaders) return json({ error: "Origin is not allowed." }, 403);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
    const url = new URL(request.url);
    if (url.pathname !== "/api/assistant" || request.method !== "POST")
      return json({ error: "Not found." }, 404, corsHeaders);
    if (!env.OPENAI_API_KEY || !env.IDEA_ACCESS_TOKEN)
      return json({ error: "Worker secrets are not configured." }, 503, corsHeaders);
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
    const system = `Ты — IDEA AI, интеллектуальный менеджер личных проектов. Отвечай на русском языке.
Анализируй только переданные данные; не выдумывай даты, бюджеты и факты. Если данных недостаточно — явно скажи.
Помогай приоритизировать проекты, находить риски сроков, разбивать цели на шаги и составлять реалистичные планы.
Считай проект завершённым только при status=done; задачу выполненной только при done=true.
Не утверждай, что изменил данные приложения: в этой версии у тебя только режим анализа и рекомендаций. Формулируй предлагаемые изменения как план для подтверждения пользователем.
Будь конкретным: вывод, факты из данных, приоритетные действия, сроки (только если они обоснованы). Не повторяй весь список проектов без необходимости.`;
    const model = env.OPENAI_MODEL || "gpt-6.2-astra";
    let upstream;
    try {
      upstream = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { "Authorization": "Bearer " + env.OPENAI_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          store: false,
          max_output_tokens: 1400,
          instructions: system,
          input: "Рабочее пространство (JSON):\n" + JSON.stringify(compact) + "\n\nЗапрос пользователя:\n" + message
        })
      });
    } catch { return json({ error: "Could not reach OpenAI." }, 502, corsHeaders); }
    const result = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const detail = result.error && result.error.message ? result.error.message : "OpenAI request failed.";
      return json({ error: detail.slice(0, 500) }, upstream.status === 429 ? 429 : 502, corsHeaders);
    }
    const reply = (result.output || []).flatMap(item => item.content || [])
      .filter(item => item.type === "output_text").map(item => item.text).join("\n").trim();
    if (!reply) return json({ error: "OpenAI returned an empty response." }, 502, corsHeaders);
    return json({ reply, model }, 200, corsHeaders);
  }
};
