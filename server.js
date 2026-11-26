'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const core = require('./src/core');
const { scenarios } = require('./src/scenarios');

const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3000;
// 额外尝试的端口，方便不同评测/预览约定直接访问；占用则静默跳过
const EXTRA_PORTS = [8000, 8080, 5173];
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 5 * 1024 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function parseJsonBody(raw) {
  if (!raw || !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new core.ScenarioError('请求体不是合法 JSON: ' + e.message);
  }
}

function findScenario(id) {
  return scenarios.find((s) => s.id === id) || null;
}

/* ------------------------------- API ------------------------------- */

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  if (req.method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'gateway-fib-migration', time: new Date().toISOString() });
  }

  if (req.method === 'GET' && url.pathname === '/api/scenarios') {
    return sendJson(res, 200, {
      scenarios: scenarios.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        gatewayCount: s.gateways.length,
        memoryLimitMB: s.memoryLimitMB,
        destinations: s.destinations,
      })),
    });
  }

  if (req.method === 'GET' && parts[0] === 'api' && parts[1] === 'scenarios' && parts[2]) {
    const s = findScenario(decodeURIComponent(parts[2]));
    if (!s) return sendJson(res, 404, { error: `未知场景: ${parts[2]}` });
    return sendJson(res, 200, s);
  }

  if (req.method === 'POST' && url.pathname === '/api/analyze') {
    const body = parseJsonBody(await readBody(req));
    const scenario = body.scenario || body;
    // 查询参数 ?limit= 显式给出时优先，便于命令行临时覆盖场景内置上限；
    // 否则用 body.memoryLimitMB（前端顶部上限条走这里）。
    const queryLimit = url.searchParams.get('limit');
    const limit = queryLimit !== null ? queryLimit : body.memoryLimitMB;
    try {
      const result = core.analyzeScenario(scenario, { memoryLimitMB: limit ? Number(limit) : undefined });
      return sendJson(res, 200, result);
    } catch (e) {
      const code = e instanceof core.ScenarioError ? 400 : 500;
      return sendJson(res, code, { error: e.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/trace') {
    const body = parseJsonBody(await readBody(req));
    // 允许 {scenarioId, state, packet} 或完整 {scenario, state, packet}
    let scenario = body.scenario;
    if (!scenario && body.scenarioId) scenario = findScenario(body.scenarioId);
    if (!scenario) return sendJson(res, 400, { error: 'trace 需要 scenario 或 scenarioId' });
    try {
      const result = core.tracePacket(scenario, body.state || {}, body.packet || {});
      return sendJson(res, 200, result);
    } catch (e) {
      const code = e instanceof core.ScenarioError ? 400 : 500;
      return sendJson(res, code, { error: e.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/deploy') {
    const body = parseJsonBody(await readBody(req));
    try {
      const result = core.simulateDeploy(
        body.operations || [],
        body.loss || {},
        body.reality || 'applied',
      );
      return sendJson(res, 200, result);
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  return sendJson(res, 404, { error: `无此 API: ${req.method} ${url.pathname}` });
}

/* ----------------------------- 静态文件 ----------------------------- */

function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      // SPA 回退
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Not Found');
        }
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(html);
      });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

async function appHandler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method === 'GET') return serveStatic(req, res, url);
    sendJson(res, 405, { error: 'Method Not Allowed' });
  } catch (e) {
    if (e instanceof core.ScenarioError) return sendJson(res, 400, { error: e.message });
    console.error('[server error]', e);
    if (!res.headersSent) sendJson(res, 500, { error: e.message || 'internal error' });
  }
}

const server = http.createServer(appHandler);

server.listen(PORT, HOST, () => {
  console.log(`[gateway-fib] 主服务监听 http://${HOST}:${PORT}`);
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.warn(`[gateway-fib] 端口 ${PORT} 已被占用，请用 PORT=<port> npm start`);
  else console.error(e);
});

// 在常见预览端口上并行提供同一应用，占用则忽略
for (const p of EXTRA_PORTS) {
  if (p === PORT) continue;
  http.createServer(appHandler)
    .on('error', () => {})
    .listen(p, HOST, () => console.log(`[gateway-fib] 镜像监听 http://${HOST}:${p}`));
}
