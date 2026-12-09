import type { ErrorEvent } from '@sentry/node-core';
import { describe, expect, it } from 'vitest';
import { scrubEvent } from './sentry.js';

describe('Sentry scrub', () => {
  it('drops bodies, cookies, queries and the person; masks credential headers', () => {
    const event = scrubEvent({
      type: undefined,
      user: { email: 'a@example.com' },
      request: { url: 'https://watch.example.com/api/rooms?k=v', data: '{"name":"x"}', cookies: { syncwatch: 'x' }, query_string: 'k=v', headers: { Authorization: 'Bearer k', 'user-agent': 'ua' } },
      breadcrumbs: [{ message: 'm', data: { url: 'https://x.example.com/?t=1' } }],
    } as ErrorEvent);
    expect(event.user).toBeUndefined();
    expect(event.request).toEqual({ url: 'https://watch.example.com/api/rooms', headers: { Authorization: '[Filtered]', 'user-agent': 'ua' } });
    expect(event.breadcrumbs?.[0]?.data).toBeUndefined();
  });
});
