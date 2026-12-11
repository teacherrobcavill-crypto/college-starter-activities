import { DurableObject } from 'cloudflare:workers';
import { createSqliteStore } from './lib/sqlite-store.mjs';
import { createStarterApi } from './lib/starter-api.mjs';

export class StarterHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.store = createSqliteStore(this.ctx.storage.sql);
      this.api = createStarterApi({ store: this.store });
    });
  }

  async fetch(request) {
    return this.api.fetch(request);
  }
}

function serveHtmlAsset(request, env, assetPath) {
  const assetUrl = new URL(assetPath, request.url);
  return env.ASSETS.fetch(new Request(assetUrl, { method: request.method, headers: request.headers }));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      const stub = env.STARTER_HUB.getByName('default');
      return stub.fetch(request);
    }

    if (pathname === '/' || pathname === '/teacher') {
      return serveHtmlAsset(request, env, '/teacher.html');
    }
    if (pathname === '/simulator') {
      return serveHtmlAsset(request, env, '/index.html');
    }
    if (pathname === '/board' || pathname.startsWith('/board/')) {
      return serveHtmlAsset(request, env, '/board.html');
    }
    if (pathname === '/join' || pathname.startsWith('/join/')) {
      return serveHtmlAsset(request, env, '/student.html');
    }

    return env.ASSETS.fetch(request);
  },
};
