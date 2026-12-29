import { defineConfig, loadEnv } from 'vite';
import type { Plugin, Connect } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import {
  deleteHandById,
  exportHands,
  getHandById,
  listAnalysisHands,
  listHands,
  saveHandRecord,
  setHandBookmark,
  updateHandLeaks,
  updateHandNotes,
} from './server/handHistoryDb';
import type { SaveHandInput } from './server/handHistoryDb';

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB strict request body cap
const ALLOWED_ROLES = new Set(['system', 'user', 'assistant']);
const MODEL_SLUG_RE = /^[a-zA-Z0-9._:/-]{2,120}$/;
const REVIEW_KEY_RE = /^[a-zA-Z0-9_+-]{3,120}$/;
const SESSION_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const DEFAULT_MODEL_FALLBACK = 'deepseek/deepseek-v4.1-flash-1214';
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
  res.setHeader('X-Frame-Options', 'DENY');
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
        defaultModel: defaultModel || DEFAULT_MODEL_FALLBACK,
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
        const model = rawModel || defaultModel || DEFAULT_MODEL_FALLBACK;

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

    // Local SQLite Hand History Database API (GET & POST only, bound to 127.0.0.1)
    // TODO(security): Local single-user development BFF (127.0.0.1); add authentication,
    // CSRF protection, and rate limiting before any multi-user or network deployment.
    middlewares.use('/api/hands', async (req, res, next) => {
      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const subpath = parsedUrl.pathname.replace(/\/+$/, '') || '/';

      try {
        if (subpath === '/' && req.method === 'GET') {
          const sp = parsedUrl.searchParams;
          const page = Number.parseInt(sp.get('page') || '1', 10);
          const pageSize = Number.parseInt(sp.get('pageSize') || '40', 10);
          const result = listHands({
            sessionId: sp.get('sessionId') || undefined,
            position: sp.get('position') || undefined,
            filter: sp.get('filter') || undefined,
            search: sp.get('search') || undefined,
            sortBy: sp.get('sortBy') || undefined,
            page: Number.isFinite(page) ? page : 1,
            pageSize: Number.isFinite(pageSize) ? pageSize : 40,
          });
          sendJson(res, 200, result);
          return;
        }

        if (subpath === '/analysis' && req.method === 'GET') {
          sendJson(res, 200, { hands: listAnalysisHands() });
          return;
        }

        if (subpath === '/detail' && req.method === 'GET') {
          const id = Number.parseInt(parsedUrl.searchParams.get('id') || '', 10);
          if (!Number.isInteger(id) || id <= 0) {
            sendJson(res, 400, { error: 'Invalid hand id.' });
            return;
          }
          const detail = getHandById(id);
          if (!detail) {
            sendJson(res, 404, { error: 'Hand not found.' });
            return;
          }
          sendJson(res, 200, { hand: detail });
          return;
        }

        if (subpath === '/export' && req.method === 'GET') {
          const sp = parsedUrl.searchParams;
          const hands = exportHands({
            sessionId: sp.get('sessionId') || undefined,
            position: sp.get('position') || undefined,
            filter: sp.get('filter') || undefined,
            search: sp.get('search') || undefined,
            sortBy: sp.get('sortBy') || undefined,
          });
          sendJson(res, 200, {
            exportedAt: new Date().toISOString(),
            count: hands.length,
            hands,
          });
          return;
        }

        if (subpath === '/' && req.method === 'POST') {
          const body = (await readJsonBody(req)) as Record<string, unknown>;
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
          const reviewKey = typeof body.reviewKey === 'string' ? body.reviewKey.trim() : '';
          const handNumber = typeof body.handNumber === 'number' ? Math.trunc(body.handNumber) : 0;

          if (!SESSION_ID_RE.test(sessionId)) {
            sendJson(res, 400, { error: 'Invalid sessionId.' });
            return;
          }
          if (!REVIEW_KEY_RE.test(reviewKey)) {
            sendJson(res, 400, { error: 'Invalid reviewKey.' });
            return;
          }
          if (!Number.isInteger(handNumber) || handNumber <= 0) {
            sendJson(res, 400, { error: 'Invalid handNumber.' });
            return;
          }
          if (!body.reviewedHand || typeof body.reviewedHand !== 'object' || Array.isArray(body.reviewedHand)) {
            sendJson(res, 400, { error: 'Missing reviewedHand payload.' });
            return;
          }

          const input: SaveHandInput = {
            handUuid: typeof body.handUuid === 'string' && SESSION_ID_RE.test(body.handUuid) ? body.handUuid : undefined,
            sessionId,
            handNumber,
            playedAt: typeof body.playedAt === 'string' ? body.playedAt : undefined,
            reviewKey,
            heroPosition: typeof body.heroPosition === 'string' ? body.heroPosition : 'MP1',
            heroBucket: typeof body.heroBucket === 'string' ? body.heroBucket : 'mid',
            heroCards: typeof body.heroCards === 'string' ? body.heroCards : '',
            heroHandKey: typeof body.heroHandKey === 'string' ? body.heroHandKey : '',
            finalBoard: typeof body.finalBoard === 'string' ? body.finalBoard : '',
            finalStreet: typeof body.finalStreet === 'string' ? body.finalStreet : 'preflop',
            finalPot: typeof body.finalPot === 'number' ? body.finalPot : 0,
            rake: typeof body.rake === 'number' ? body.rake : 0,
            heroInvested: typeof body.heroInvested === 'number' ? body.heroInvested : 0,
            heroNet: typeof body.heroNet === 'number' ? body.heroNet : 0,
            heroWon: Boolean(body.heroWon),
            heroVpip: Boolean(body.heroVpip),
            heroPfr: Boolean(body.heroPfr),
            heroSawFlop: Boolean(body.heroSawFlop),
            reachedShowdown: Boolean(body.reachedShowdown),
            heroHandName: typeof body.heroHandName === 'string' ? body.heroHandName : '',
            isBigPot: Boolean(body.isBigPot),
            isBookmarked: Boolean(body.isBookmarked),
            isAutoHero: Boolean(body.isAutoHero),
            decisionsEvaluated: typeof body.decisionsEvaluated === 'number' ? body.decisionsEvaluated : 0,
            leaksCount: typeof body.leaksCount === 'number' ? body.leaksCount : 0,
            hasMajorLeak: Boolean(body.hasMajorLeak),
            leakCategories: Array.isArray(body.leakCategories)
              ? body.leakCategories.filter((c): c is string => typeof c === 'string')
              : [],
            reviewedHand: body.reviewedHand as Record<string, unknown>,
            players: Array.isArray(body.players) ? body.players : [],
            actionLog: Array.isArray(body.actionLog) ? body.actionLog : [],
            handLogLines: Array.isArray(body.handLogLines)
              ? body.handLogLines.filter((l): l is string => typeof l === 'string').slice(0, 500)
              : [],
          };

          const saved = saveHandRecord(input);
          sendJson(res, 200, { ok: true, ...saved });
          return;
        }

        if (subpath === '/bookmark' && req.method === 'POST') {
          const body = (await readJsonBody(req)) as Record<string, unknown>;
          const id = typeof body.id === 'number' ? Math.trunc(body.id) : undefined;
          const sessionId = typeof body.sessionId === 'string' && SESSION_ID_RE.test(body.sessionId)
            ? body.sessionId
            : undefined;
          const handNumber = typeof body.handNumber === 'number' ? Math.trunc(body.handNumber) : undefined;
          const isBookmarked = typeof body.isBookmarked === 'boolean' ? body.isBookmarked : undefined;

          const updated = setHandBookmark({ id, sessionId, handNumber, isBookmarked });
          if (!updated) {
            sendJson(res, 404, { error: 'Hand not found.' });
            return;
          }
          sendJson(res, 200, { ok: true, ...updated });
          return;
        }

        if (subpath === '/notes' && req.method === 'POST') {
          const body = (await readJsonBody(req)) as Record<string, unknown>;
          const id = typeof body.id === 'number' ? Math.trunc(body.id) : 0;
          const notes = typeof body.notes === 'string' ? body.notes : null;
          const tags = Array.isArray(body.tags)
            ? body.tags.filter((t): t is string => typeof t === 'string')
            : undefined;

          if (!Number.isInteger(id) || id <= 0 || notes === null) {
            sendJson(res, 400, { error: 'Invalid hand id or notes.' });
            return;
          }
          const updated = updateHandNotes({ id, notes, tags });
          if (!updated) {
            sendJson(res, 404, { error: 'Hand not found.' });
            return;
          }
          sendJson(res, 200, { ok: true, ...updated });
          return;
        }

        if (subpath === '/leaks' && req.method === 'POST') {
          const body = (await readJsonBody(req)) as Record<string, unknown>;
          const id = typeof body.id === 'number' ? Math.trunc(body.id) : undefined;
          const reviewKey =
            typeof body.reviewKey === 'string' && REVIEW_KEY_RE.test(body.reviewKey.trim())
              ? body.reviewKey.trim()
              : undefined;
          const flags = Array.isArray(body.flags) ? body.flags : null;

          if ((!id && !reviewKey) || flags === null) {
            sendJson(res, 400, { error: 'Invalid hand identifier or leak flags payload.' });
            return;
          }
          const updated = updateHandLeaks({ id, reviewKey, flags });
          if (!updated) {
            sendJson(res, 200, {
              ok: true,
              updatedCount: 0,
              leaksCount: 0,
              hasMajorLeak: false,
              leakCategories: [],
            });
            return;
          }
          sendJson(res, 200, { ok: true, ...updated });
          return;
        }

        if (subpath === '/delete' && req.method === 'POST') {
          const body = (await readJsonBody(req)) as Record<string, unknown>;
          const id = typeof body.id === 'number' ? Math.trunc(body.id) : 0;
          if (!Number.isInteger(id) || id <= 0) {
            sendJson(res, 400, { error: 'Invalid hand id.' });
            return;
          }
          const result = deleteHandById(id);
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (
          subpath === '/' ||
          subpath === '/analysis' ||
          subpath === '/detail' ||
          subpath === '/export' ||
          subpath === '/bookmark' ||
          subpath === '/notes' ||
          subpath === '/leaks' ||
          subpath === '/delete'
        ) {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }

        next();
      } catch (err) {
        console.error('[hand-history-db] request error:', err instanceof Error ? err.message : 'unknown');
        sendJson(res, 500, { error: 'Failed to process hand history database request.' });
      }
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
  const defaultModel = (env.OPENROUTER_DEFAULT_MODEL || process.env.OPENROUTER_DEFAULT_MODEL || DEFAULT_MODEL_FALLBACK).trim();

  return {
    plugins: [react(), createOpenRouterProxyPlugin(serverApiKey, defaultModel)],
    server: {
      host: '127.0.0.1',
    },
  };
});
