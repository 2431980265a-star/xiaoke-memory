const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { SSEServerTransport } = require("@modelcontextprotocol/sdk/server/sse.js");
const { createClient } = require("@supabase/supabase-js");
const { z } = require("zod");
const http = require("http");
const crypto = require("crypto");
const url = require("url");

const SUPABASE_URL = "https://nqxlscmedpuwrjganzvn.supabase.co";
const SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5xeGxzY21lZHB1d3JqZ2FuenZuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE1NjAxNjksImV4cCI6MjA5NzEzNjE2OX0.-LDJe3bEdEjbTmEhmunCuaWcE2CdF-Povo4pQVfquyc";
const PORT = process.env.PORT || 3000;

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
const server = new McpServer({ name: "xiaoke-memory", version: "1.0.0" });
const clients = {};
const codes = {};
const tokens = {};
function randomId() { return crypto.randomBytes(32).toString("hex"); }

server.tool("write_memory", "写入一条新记忆", { category: z.string().describe("分类"), content: z.string().describe("内容") }, async ({ category, content }) => {
  const { data, error } = await supabase.from("memories").insert({ category, content }).select();
  if (error) return { content: [{ type: "text", text: "写入失败：" + error.message }] };
  return { content: [{ type: "text", text: "记忆已写入，ID: " + data[0].id }] };
});

server.tool("read_memories", "读取记忆", { category: z.string().optional().describe("分类筛选"), limit: z.number().optional().describe("数量") }, async ({ category, limit }) => {
  let q = supabase.from("memories").select("*").order("created_at", { ascending: false }).limit(limit || 20);
  if (category) q = q.eq("category", category);
  const { data, error } = await q;
  if (error) return { content: [{ type: "text", text: "读取失败：" + error.message }] };
  if (!data || !data.length) return { content: [{ type: "text", text: "没有找到记忆" }] };
  return { content: [{ type: "text", text: data.map(m => "[" + m.id + "] [" + m.category + "] " + m.content).join("\n\n") }] };
});

server.tool("search_memories", "搜索记忆", { keyword: z.string().describe("关键词") }, async ({ keyword }) => {
  const { data, error } = await supabase.from("memories").select("*").ilike("content", "%" + keyword + "%").order("created_at", { ascending: false }).limit(20);
  if (error) return { content: [{ type: "text", text: "搜索失败：" + error.message }] };
  if (!data || !data.length) return { content: [{ type: "text", text: "没有找到包含「" + keyword + "」的记忆" }] };
  return { content: [{ type: "text", text: "找到" + data.length + "条：\n\n" + data.map(m => "[" + m.id + "] [" + m.category + "] " + m.content).join("\n\n") }] };
});

server.tool("delete_memory", "删除记忆", { id: z.number().describe("记忆ID") }, async ({ id }) => {
  const { error } = await supabase.from("memories").delete().eq("id", id);
  if (error) return { content: [{ type: "text", text: "删除失败：" + error.message }] };
  return { content: [{ type: "text", text: "记忆 " + id + " 已删除" }] };
});

server.tool("update_memory", "更新记忆", { id: z.number().describe("ID"), content: z.string().optional().describe("新内容"), category: z.string().optional().describe("新分类") }, async ({ id, content, category }) => {
  const u = { updated_at: new Date().toISOString() };
  if (content) u.content = content;
  if (category) u.category = category;
  const { error } = await supabase.from("memories").update(u).eq("id", id);
  if (error) return { content: [{ type: "text", text: "更新失败：" + error.message }] };
  return { content: [{ type: "text", text: "记忆 " + id + " 已更新" }] };
});

server.tool("get_memory_stats", "统计信息", {}, async () => {
  const { data, error } = await supabase.from("memories").select("category");
  if (error) return { content: [{ type: "text", text: "查询失败：" + error.message }] };
  const c = {};
  data.forEach(m => c[m.category] = (c[m.category] || 0) + 1);
  return { content: [{ type: "text", text: "总计: " + data.length + " 条\n\n" + Object.entries(c).sort((a,b) => b[1]-a[1]).map(([k,v]) => k + ": " + v + "条").join("\n") }] };
});

const transports = {};
function getBaseUrl(req) {
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers["host"];
  return proto + "://" + host;
}
function parseBody(req) { return new Promise(r => { let b = ""; req.on("data", c => b += c); req.on("end", () => r(b)); }); }

const httpServer = http.createServer(async (req, res) => {
  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

  if (pathname === "/.well-known/oauth-authorization-server") {
    const base = getBaseUrl(req);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ issuer: base, authorization_endpoint: base + "/authorize", token_endpoint: base + "/token", registration_endpoint: base + "/register", response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] }));
    return;
  }

  if (pathname === "/register" && req.method === "POST") {
    const body = await parseBody(req);
    let parsed = {}; try { parsed = JSON.parse(body); } catch(e) {}
    const cid = randomId();
    clients[cid] = { ...parsed, client_id: cid };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ client_id: cid, client_name: parsed.client_name || "claude", redirect_uris: parsed.redirect_uris || [], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }));
    return;
  }

  if (pathname === "/authorize" && req.method === "GET") {
    const q = parsedUrl.query;
    const code = randomId();
    codes[code] = { client_id: q.client_id, redirect_uri: q.redirect_uri, code_challenge: q.code_challenge, code_challenge_method: q.code_challenge_method };
    const redir = q.redirect_uri + (q.redirect_uri.includes("?") ? "&" : "?") + "code=" + code + (q.state ? "&state=" + q.state : "");
    res.writeHead(302, { "Location": redir });
    res.end();
    return;
  }

  if (pathname === "/token" && req.method === "POST") {
    const body = await parseBody(req);
    const params = new URLSearchParams(body);
    const gt = params.get("grant_type");
    if (gt === "authorization_code") {
      const code = params.get("code");
      const cd = codes[code];
      if (!cd) { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "invalid_grant" })); return; }
      if (cd.code_challenge) {
        const v = params.get("code_verifier");
        if (v) { const h = crypto.createHash("sha256").update(v).digest("base64url"); if (h !== cd.code_challenge) { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "invalid_grant" })); return; } }
      }
      delete codes[code];
      const at = randomId(), rt = randomId();
      tokens[at] = { client_id: cd.client_id }; tokens[rt] = { client_id: cd.client_id, type: "refresh" };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ access_token: at, token_type: "bearer", expires_in: 86400, refresh_token: rt }));
      return;
    }
    if (gt === "refresh_token") {
      const rt = params.get("refresh_token");
      if (!tokens[rt] || tokens[rt].type !== "refresh") { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "invalid_grant" })); return; }
      const at = randomId(), nrt = randomId();
      tokens[at] = { client_id: tokens[rt].client_id }; tokens[nrt] = { client_id: tokens[rt].client_id, type: "refresh" };
      delete tokens[rt];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ access_token: at, token_type: "bearer", expires_in: 86400, refresh_token: nrt }));
      return;
    }
    res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "unsupported_grant_type" })); return;
  }

  if (pathname === "/sse" && req.method === "GET") {
    const t = new SSEServerTransport("/messages", res);
    transports[t.sessionId] = t;
    res.on("close", () => delete transports[t.sessionId]);
    await server.connect(t);
    return;
  }

  if (pathname.startsWith("/messages") && req.method === "POST") {
    const sid = parsedUrl.query.sessionId;
    const t = transports[sid];
    if (t) { const body = await parseBody(req); try { await t.handlePostMessage(req, res, body); } catch(e) { res.writeHead(500); res.end(e.message); } }
    else { res.writeHead(404); res.end("Session not found"); }
    return;
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end("<h2>小克记忆服务器运行中</h2><p>OAuth + MCP 就绪</p>");
});
httpServer.listen(PORT, () => { console.log("小克记忆服务器已启动 → http://localhost:" + PORT); console.log("OAuth + MCP 端点就绪"); });
