import { defineConfig, loadEnv } from 'vite';
import type { Plugin, Connect } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import react from '@vitejs/plugin-react';

const MAX_BODY_BYTES = 512 * 1024; // 512 KB strict request body cap
const ALLOWED_ROLES = new Set(['system', 'user', 'assistant']);
const MODEL_SLUG_RE = /^[a-zA-Z0-9._:/-]{2,120}$/;
const REVIEW_KEY_RE = /^[a-zA-Z0-9_-]{3,120}$/;
const REVIEWS_DIR = path.resolve(process.cwd(), 'data', 'llm-reviews');
const MAX_UI_REVIEWS_RETURNED = 50;

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });

    req.on('error', () => reject(new Error('Request stream error')));
  });
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(payload));
}

function createOpenRouterProxyPlugin(serverApiKey: string, defaultModel: string): Plugin {
  const attachMiddleware = (middlewares: Connect.Server) => {
    // Status endpoint: tells UI whether a server-side key is configured (never reveals the key)
    middlewares.use('/api/openrouter/status', (req, res, next) => {
      if (req.method !== 'GET') {
        if (req.url && req.url !== '/') return next();
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }
      sendJson(res, 200, {
        serverKeyConfigured: Boolean(serverApiKey),
        defaultModel: defaultModel || 'google/gemini-helium',
      });
    });

    // BFF chat completion proxy to OpenRouter over HTTPS
    middlewares.use('/api/openrouter/chat', async (req, res, next) => {
      if (req.url && req.url !== '/') return next();
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      try {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const rawModel = typeof body.model === 'string' ? body.model.trim() : '';
        const model = rawModel || defaultModel || 'google/gemini-helium';

        if (!MODEL_SLUG_RE.test(model)) {
          sendJson(res, 400, { error: 'Invalid OpenRouter model identifier.' });
          return;
        }

        if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 40) {
          sendJson(res, 400, { error: 'Messages must be a non-empty array (max 40 turns).' });
          return;
        }

        const sanitizedMessages: { role: string; content: string }[] = [];
        for (const msg of body.messages) {
          if (!msg || typeof msg !== 'object') {
            sendJson(res, 400, { error: 'Malformed message entry.' });
            return;
          }
          const rec = msg as Record<string, unknown>;
          if (typeof rec.role !== 'string' || !ALLOWED_ROLES.has(rec.role) || typeof rec.content !== 'string') {
            sendJson(res, 400, { error: 'Invalid message role or content.' });
            return;
          }
          if (rec.content.length > 32000) {
            sendJson(res, 400, { error: 'Message content exceeds length limit.' });
            return;
          }
          sanitizedMessages.push({ role: rec.role, content: rec.content });
        }

        // Prefer server-side env key; fall back to session-only header key if provided
        const headerKeyRaw = req.headers['x-openrouter-key'];
        const headerKey = typeof headerKeyRaw === 'string' ? headerKeyRaw.trim() : '';
        const apiKey = serverApiKey || headerKey;

        if (!apiKey) {
          sendJson(res, 401, {
            error: 'No OpenRouter API key configured. Add OPENROUTER_API_KEY to .env.local or enter a session key in the AI Review settings.',
          });
          return;
        }

        const temperature =
          typeof body.temperature === 'number' && Number.isFinite(body.temperature)
            ? Math.max(0, Math.min(1, body.temperature))
            : 0.3;

        const upstreamRes = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'HTTP-Referer': 'http://localhost:5173',
            'X-Title': 'Limit Poker Simulator Hand Coach',
          },
          body: JSON.stringify({
            model,
            messages: sanitizedMessages,
            temperature,
          }),
        });

        const upstreamText = await upstreamRes.text();
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(upstreamText) as Record<string, unknown>;
        } catch {
          // Non-JSON upstream error
        }

        if (!upstreamRes.ok) {
          const errObj = parsed.error as Record<string, unknown> | undefined;
          const errMsg =
            (typeof errObj?.message === 'string' && errObj.message) ||
            `OpenRouter returned HTTP ${upstreamRes.status}`;
          sendJson(res, upstreamRes.status >= 400 && upstreamRes.status < 600 ? upstreamRes.status : 502, {
            error: errMsg,
          });
          return;
        }

        const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
        const firstChoice = choices[0] as Record<string, unknown> | undefined;
        const message = firstChoice?.message as Record<string, unknown> | undefined;
        const content = typeof message?.content === 'string' ? message.content : '';

        if (!content) {
          sendJson(res, 502, { error: 'OpenRouter returned an empty response.' });
          return;
        }

        sendJson(res, 200, {
          content,
          model: typeof parsed.model === 'string' ? parsed.model : model,
          usage: parsed.usage ?? null,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unexpected server proxy error';
        sendJson(res, 500, { error: message });
      }
    });

    // Permanent local disk archive for ALL generated LLM hand reviews (data/llm-reviews/*.json)
    middlewares.use('/api/reviews', async (req, res, next) => {
      if (req.url && req.url !== '/') return next();

      if (req.method === 'GET') {
        try {
          await fs.mkdir(REVIEWS_DIR, { recursive: true });
          const entries = await fs.readdir(REVIEWS_DIR);
          const jsonFiles = entries.filter(f => f.endsWith('.json') && REVIEW_KEY_RE.test(f.slice(0, -5)));

          const loaded: Record<string, unknown>[] = [];
          for (const file of jsonFiles) {
            const safeName = path.basename(file);
            const fullPath = path.resolve(REVIEWS_DIR, safeName);
            if (!fullPath.startsWith(REVIEWS_DIR + path.sep)) continue;
            try {
              const raw = await fs.readFile(fullPath, 'utf-8');
              const parsed = JSON.parse(raw) as Record<string, unknown>;
              if (parsed && typeof parsed === 'object' && typeof parsed.reviewKey === 'string') {
                loaded.push(parsed);
              }
            } catch {
              // Skip malformed file cleanly
            }
          }

          loaded.sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
          sendJson(res, 200, {
            totalOnDisk: loaded.length,
            reviews: loaded.slice(0, MAX_UI_REVIEWS_RETURNED),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Failed to read reviews directory';
          sendJson(res, 500, { error: message });
        }
        return;
      }

      if (req.method === 'POST') {
        try {
          const body = (await readJsonBody(req)) as Record<string, unknown>;
          const rawKey = typeof body.reviewKey === 'string' ? body.reviewKey.trim() : '';
          if (!REVIEW_KEY_RE.test(rawKey)) {
            sendJson(res, 400, { error: 'Invalid reviewKey format.' });
            return;
          }
          if (!body.hand || typeof body.hand !== 'object' || !Array.isArray(body.completedTurns)) {
            sendJson(res, 400, { error: 'Invalid review payload.' });
            return;
          }

          // Whitelist only expected non-secret review fields (never persist credentials)
          const safeRecord = {
            schemaVersion: 1,
            reviewKey: rawKey,
            savedAtIso: new Date().toISOString(),
            updatedAt: typeof body.updatedAt === 'number' && Number.isFinite(body.updatedAt) ? body.updatedAt : Date.now(),
            handCount: typeof body.handCount === 'number' ? body.handCount : 0,
            model: typeof body.model === 'string' ? body.model.slice(0, 120) : '',
            blindMode: Boolean(body.blindMode),
            nextDecisionIdx: typeof body.nextDecisionIdx === 'number' ? body.nextDecisionIdx : 0,
            wrapUpCompleted: Boolean(body.wrapUpCompleted),
            hand: body.hand,
            completedTurns: body.completedTurns,
          };

          await fs.mkdir(REVIEWS_DIR, { recursive: true });
          const safeFileName = `${path.basename(rawKey)}.json`;
          const targetPath = path.resolve(REVIEWS_DIR, safeFileName);
          if (!targetPath.startsWith(REVIEWS_DIR + path.sep)) {
            sendJson(res, 400, { error: 'Invalid target path.' });
            return;
          }

          await fs.writeFile(targetPath, JSON.stringify(safeRecord, null, 2), 'utf-8');
          sendJson(res, 200, {
            ok: true,
            reviewKey: rawKey,
            file: `data/llm-reviews/${safeFileName}`,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Failed to save review';
          sendJson(res, 500, { error: message });
        }
        return;
      }

      sendJson(res, 405, { error: 'Method not allowed' });
    });
  };

  return {
    name: 'openrouter-bff-proxy',
    configureServer(server) {
      attachMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachMiddleware(server.middlewares);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const serverApiKey = (env.OPENROUTER_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
  const defaultModel = (env.OPENROUTER_DEFAULT_MODEL || process.env.OPENROUTER_DEFAULT_MODEL || 'google/gemini-helium').trim();

  return {
    plugins: [react(), createOpenRouterProxyPlugin(serverApiKey, defaultModel)],
    server: {
      host: '127.0.0.1',
    },
  };
});
