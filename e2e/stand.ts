import { expect, type Page } from '@playwright/test';

// The stand's admin token (e2e/run.sh): token mode, one admin.
export const TOKEN = process.env.ADMIN_TOKEN ?? '';

export async function signIn(page: Page, token = TOKEN): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Admin token').fill(token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'What’s on' })).toBeVisible();
}

export interface MeBody {
  me: { id: string; email: string; level: string; admin: boolean; library: boolean } | null;
  guest: { id: string; roomId: string } | null;
  signIn: string;
}

export async function me(page: Page): Promise<MeBody> {
  return (await (await page.request.get('/api/account/me')).json()) as MeBody;
}

// Same-origin only: a state-changing POST without the site's Origin is refused (Playwright's page.request sends none).
export async function signOut(page: Page): Promise<number> {
  const origin = new URL(page.url()).origin;
  return (await page.request.post('/api/account/sign-out', { data: {}, headers: { origin } })).status();
}

/**
 * A raw Socket.IO v4 client inside the page: the browser sends whatever cookies the page has, as the app's own
 * socket does. Frames: `0` open → `40` connect (`44` refused) → `42[...]` events. With a room, sends `join-room`
 * and resolves on the first event or a disconnect (`41`).
 */
export function probeSocket(page: Page, roomId: string | null): Promise<string[]> {
  return page.evaluate(
    (room) =>
      new Promise<string[]>((resolve) => {
        const frames: string[] = [];
        const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`);
        const done = () => {
          ws.close();
          resolve(frames);
        };
        ws.onmessage = (event) => {
          const frame = String(event.data);
          if (frame === '2') return ws.send('3');
          frames.push(frame);
          if (frame.startsWith('0')) ws.send('40');
          else if (frame.startsWith('40')) {
            if (room) ws.send(`42${JSON.stringify(['join-room', room])}`);
            else done();
          } else done();
        };
        ws.onclose = () => resolve(frames);
        setTimeout(done, 8000);
      }),
    roomId,
  );
}

/** Opens a socket and keeps it connected in `window.__held`, for a check after the session has ended. */
export async function holdSocket(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`);
        const held = { ws, frames: [] as string[] };
        (window as unknown as { __held: typeof held }).__held = held;
        ws.onmessage = (event) => {
          const frame = String(event.data);
          if (frame === '2') return ws.send('3');
          held.frames.push(frame);
          if (frame.startsWith('0')) ws.send('40');
          else if (frame.startsWith('40')) resolve();
          else if (frame.startsWith('44')) reject(new Error(frame));
        };
      }),
  );
}

/** Sends `join-room` on the held socket; resolves with the frames that followed and whether it was closed. */
export function joinOnHeld(page: Page, roomId: string): Promise<{ frames: string[]; closed: boolean }> {
  return page.evaluate(
    (room) =>
      new Promise<{ frames: string[]; closed: boolean }>((resolve) => {
        const { ws, frames } = (window as unknown as { __held: { ws: WebSocket; frames: string[] } }).__held;
        const from = frames.length;
        const finish = () => resolve({ frames: frames.slice(from), closed: ws.readyState !== WebSocket.OPEN || frames.slice(from).includes('41') });
        ws.addEventListener('close', finish);
        ws.send(`42${JSON.stringify(['join-room', room])}`);
        setTimeout(finish, 4000);
      }),
    roomId,
  );
}
