import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { createAccountData } from './account-data.js';
import { createAuth, isAdmin, type Principal as AuthPrincipal, type SignInInfo } from './auth/index.js';
import type { SignInState } from './auth/types.js';
import type { Env } from './env.js';

/** The signed-in person as the rest of the app sees them: `id` is `users.id`; admin and the library follow the level. */
export interface Principal extends Omit<AuthPrincipal, 'name'> {
  id: string;
  name: string;
  admin: boolean;
  library: boolean;
}

type Headers_ = FastifyRequest['headers'] | Headers;

export interface AppAuth {
  info: SignInInfo;
  resolve(headers: Headers_): Promise<{ principal: Principal | null; signIn: SignInState }>;
  getPrincipal(headers: Headers_): Promise<Principal | null>;
  fastifyPlugin: ReturnType<typeof createAuth>['fastifyPlugin'];
  checks: ReturnType<typeof createAuth>['checks'];
}

/** `library`: the instance has a library at all (LIBRARY_ROOT set); without one nobody is a library member. */
export function principalOf(base: AuthPrincipal, library = true): Principal {
  return {
    ...base,
    id: base.userId,
    name: base.name?.trim() || base.email.split('@')[0] || 'Anon',
    admin: isAdmin(base),
    library: library && isAdmin(base),
  };
}

export function createAppAuth(env: Env, pool: Pool, log: (event: string, fields: Record<string, unknown>) => void): AppAuth {
  const auth = createAuth({
    config: env.auth,
    pool,
    baseUrl: env.siteUrl,
    secret: env.sessionSecret,
    secureCookie: env.secureCookie,
    sessionDays: env.sessionDays,
    cookieName: 'syncwatch',
    accountData: createAccountData(pool, env.uploadRoot),
    log,
  });
  return {
    info: auth.info,
    resolve: async (headers) => {
      const { principal, signIn } = await auth.resolve(headers);
      return { principal: principal ? principalOf(principal, env.libraryRoot !== null) : null, signIn };
    },
    getPrincipal: async (headers) => {
      const principal = await auth.getPrincipal(headers);
      return principal ? principalOf(principal, env.libraryRoot !== null) : null;
    },
    fastifyPlugin: auth.fastifyPlugin,
    checks: auth.checks,
  };
}
