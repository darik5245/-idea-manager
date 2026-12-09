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
Ты можешь предлагать только безопасные операции над существующими проектами и задачами. Никогда не утверждай, что уже изменил данные. Если пользователь просит изменить данные, верни строго JSON без Markdown в формате {"reply":"краткое объяснение","actions":[...]}. Допустимые операции: {"type":"update_project","id":"точный id из данных","changes":{"title":"...","category":"...","priority":1,"status":"active или done","startDate":"YYYY-MM-DD или пустая строка","endDate":"YYYY-MM-DD или пустая строка","budget":число}} и {"type":"add_task","id":"точный id из данных","text":"текст задачи"}. В changes включай только действительно запрошенные поля. Для обычного анализа верни {"reply":"ответ","actions":[]}. Не создавай проекты, не удаляй ничего, не меняй ID, не придумывай ID, не предлагай неизвестные поля. Если запрос неоднозначен или не хватает данных, задай вопрос в reply и верни пустой actions. id копируй точно из переданных данных. Не более 10 действий. Будь конкретным.`;
    try {
      const result = await env.AI.run("@cf/zai-org/glm-4.7-flash", {
        messages: [
          { role: "system", content: system },
          { role: "user", content: "Рабочее пространство (JSON):\n" + JSON.stringify(compact) + "\n\nЗапрос пользователя:\n" + message }
        ],
        max_tokens: 900,
        temperature: 0.3
      });
      const raw = typeof result === "string" ? result :
        (result?.response || result?.choices?.[0]?.message?.content || result?.result?.response || "");
      if (!raw) return json({ error: "Cloudflare AI returned an empty response." }, 502, corsHeaders);
      let parsed;
      try {
        const cleaned = raw.trim().replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/i, "");
        parsed = JSON.parse(cleaned);
      } catch {
        return json({ reply: raw.slice(0, 5000), actions: [], model: "@cf/zai-org/glm-4.7-flash", provider: "Cloudflare Workers AI" }, 200, corsHeaders);
      }
      const reply = typeof parsed.reply === "string" ? parsed.reply.slice(0, 5000) : "Проверь предложение ниже.";
      const allowedKeys = ["title","category","priority","status","startDate","endDate","budget"];
      const knownIds = new Set(compact.map(p => p.id));
      const actions = (Array.isArray(parsed.actions) ? parsed.actions : []).filter(a => {
        if (!a || typeof a !== "object" || !knownIds.has(String(a.id))) return false;
        if (a.type === "add_task") return typeof a.text === "string" && a.text.trim().length > 0 && a.text.length <= 500;
        if (a.type !== "update_project" || !a.changes || typeof a.changes !== "object") return false;
        const entries = Object.entries(a.changes);
        if (!entries.length || entries.some(([k]) => !allowedKeys.includes(k))) return false;
        return entries.every(([k,v]) => {
          if (k === "title") return typeof v === "string" && v.trim().length > 0 && v.length <= 500;
          if (k === "category") return typeof v === "string" && v.length <= 80;
          if (k === "priority") return [1,2,3,"1","2","3"].includes(v);
          if (k === "status") return ["active","done"].includes(v);
          if (k === "startDate" || k === "endDate") return typeof v === "string" && (v === "" || /^\\d{4}-\\d{2}-\\d{2}$/.test(v));
          if (k === "budget") return Number.isFinite(Number(v)) && Number(v) >= 0;
          return false;
        });
      }).slice(0, 10);
      return json({ reply, actions, model: "@cf/zai-org/glm-4.7-flash", provider: "Cloudflare Workers AI" }, 200, corsHeaders);
    } catch (error) {
      const detail = String(error?.message || error || "Workers AI request failed.").slice(0, 500);
      return json({ error: detail }, 502, corsHeaders);
    }
  }
};
