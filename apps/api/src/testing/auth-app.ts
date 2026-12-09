import Fastify, { type FastifyInstance } from 'fastify';
import type { createAuth } from '../auth/index.js';
import { trustProxyOption } from '../lib/proxy.js';

/** The sign-in alone behind one trusted proxy (tests tell clients apart by X-Forwarded-For), with `/me` as the auth module sees it. */
export function authApp(auth: ReturnType<typeof createAuth>): FastifyInstance {
  const app = Fastify({ logger: false, trustProxy: trustProxyOption(1) });
  void app.register(auth.fastifyPlugin);
  app.get('/api/account/me', async (request) => {
    const { principal, signIn } = await auth.resolve(request.headers);
    return { user: principal, signIn, auth: auth.info };
  });
  return app;
}
