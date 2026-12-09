import { expect, test, type Page } from '@playwright/test';
import { holdSocket, joinOnHeld, me, probeSocket, signIn, signOut, TOKEN } from './stand';

// Token sign-in: Socket.IO takes the principal from the same session cookie, a guest is kept to its room; a wrong
// token says so, and the sixth wrong try in a minute is refused 429. The limit test runs last: it locks this address
// out of sign-in for a minute.

const post = (page: Page, url: string, data: unknown) =>
  page.request.post(url, { data, headers: { origin: new URL(page.url()).origin } });

async function newRoom(page: Page): Promise<string> {
  const res = await post(page, '/api/rooms', { name: `Socket ${Date.now()}`, visibility: 'PRIVATE', password: '' });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { id: string }).id;
}

test('sockets: signed-in joins, guest joins its room only, after sign-out refused and dropped', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signIn(page);
  const roomId = await newRoom(page);
  const otherRoom = await newRoom(page);

  // Signed in: connect, join, the room's state arrives.
  const signed = await probeSocket(page, roomId);
  expect(signed.some((f) => f.startsWith('40'))).toBe(true);
  expect(signed.find((f) => f.startsWith('42'))).toMatch(/^42\["sync"/);

  // Guest by the room's invite link, in a browser without an account.
  const invite = ((await (await page.request.get(`/api/rooms/${roomId}`)).json()) as { room: { invite: { token: string } } }).room.invite.token;
  const guestCtx = await browser.newContext();
  const guest = await guestCtx.newPage();
  await guest.goto('/welcome');
  expect((await post(guest, `/api/join/${invite}/guest`, { name: 'Ola', password: '' })).status()).toBe(200);
  expect((await me(guest)).guest).toMatchObject({ roomId });
  const asGuest = await probeSocket(guest, roomId);
  expect(asGuest.find((f) => f.startsWith('42'))).toMatch(/^42\["sync"/);
  const elsewhere = await probeSocket(guest, otherRoom);
  expect(elsewhere.find((f) => f.startsWith('42'))).toBe('42["room-error","Room not found"]');

  // Nobody: refused at the handshake.
  const anonCtx = await browser.newContext();
  const anon = await anonCtx.newPage();
  await anon.goto('/welcome');
  expect((await probeSocket(anon, null)).find((f) => f.startsWith('4'))).toMatch(/^44/);

  // A socket held open across sign-out is dropped on its next join; the old cookie no longer opens one.
  const held = await ctx.newPage();
  await held.goto('/');
  await holdSocket(held);
  const cookies = await ctx.cookies();
  expect(await signOut(page)).toBe(200);
  const after = await joinOnHeld(held, roomId);
  expect(after.frames).toContain('42["room-error","Room not found"]');
  expect(after.closed).toBe(true);
  await ctx.addCookies(cookies);
  expect((await probeSocket(page, null)).find((f) => f.startsWith('4'))).toMatch(/^44/);

  await Promise.all([ctx.close(), guestCtx.close(), anonCtx.close()]);
});

test('AC6 a wrong token says so and stays on the form', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Admin token').fill(`wrong-${TOKEN}`);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('That token is not right.');
  await expect(page.getByLabel('Admin token')).toBeVisible();
  expect((await me(page)).me).toBeNull();
});

test('AC6 the sixth wrong try within a minute answers 429, and the screen says to wait', async ({ page }) => {
  await page.goto('/login');
  const origin = new URL(page.url()).origin;
  const statuses: number[] = [];
  for (let i = 0; i < 5; i++) {
    const res = await page.request.post('/api/account/sign-in/token', { data: { token: `wrong-${i}-${TOKEN}` }, headers: { origin } });
    statuses.push(res.status());
  }
  expect(statuses.filter((s) => s === 401).length).toBeGreaterThanOrEqual(4);
  await page.getByLabel('Admin token').fill(TOKEN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Too many tries, wait a minute.');
  expect((await me(page)).me).toBeNull();
});
