import type { ErrorEvent } from '@sentry/node-core';

// What a Sentry event must never carry: request bodies, cookies, query strings and credential headers (a chat line
// or a guest name may ride in a body; a header may hold a key), and who the person was.

const SECRET_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key']);

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const req = event.request;
  if (req) {
    delete req.data;
    delete req.cookies;
    delete req.query_string;
    delete req.env;
    if (req.url) req.url = req.url.split('?')[0]!;
    if (req.headers) for (const name of Object.keys(req.headers)) if (SECRET_HEADERS.has(name.toLowerCase())) req.headers[name] = '[Filtered]';
  }
  delete event.user;
  for (const crumb of event.breadcrumbs ?? []) delete crumb.data;
  return event;
}
