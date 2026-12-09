import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { me, signIn } from './stand';

// The admin signs in with the token, opens a room, picks the sample clip and chats; a guest comes in by its invite
// link, sees the chat, follows play, pause and seek, and is kept to that one room. Screenshots at 1280 and 390 go to
// SHOTS_DIR when it is set.

const SHOTS = process.env.SHOTS_DIR;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const [w, h] of [
    [1280, 800],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, `${name}-${w}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(SHOTS, `${name}-1280-dark.png`), fullPage: true });
  await page.emulateMedia({ colorScheme: 'light' });
}

const source = (page: Page) => page.evaluate(() => document.querySelector('video')?.currentSrc ?? '');
const position = (page: Page) => page.evaluate(() => document.querySelector('video')?.currentTime ?? -1);
const paused = (page: Page) => page.evaluate(() => document.querySelector('video')?.paused ?? true);
// HAVE_FUTURE_DATA: the player holds data past its playhead, so it is not waiting on the network.
const ready = (page: Page) => page.evaluate(() => (document.querySelector('video')?.readyState ?? 0) >= 3);

/**
 * The two players agree on playing and on the position (≤ 1.5 s) within 3 s of both having the clip loaded. Loading
 * the clip on a cold, slow runner is not what is measured, so it is awaited first as an observable state.
 */
async function inSync(a: Page, b: Page, playing: boolean) {
  for (const page of [a, b]) {
    await expect
      .poll(async () => (await paused(page)) === !playing && (await ready(page)), { timeout: 30_000 })
      .toBe(true);
  }
  await expect
    .poll(
      async () => {
        const [pa, pb, sa, sb] = await Promise.all([position(a), position(b), paused(a), paused(b)]);
        return sa === !playing && sb === !playing && Math.abs(pa - pb) <= 1.5;
      },
      { timeout: 3000 },
    )
    .toBe(true);
}

test('account and guest share one room', async ({ browser }) => {
  const owner = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  // Signed out: `/` is the static landing, real HTML.
  const landing = await owner.request.get('/');
  expect(await landing.text()).toContain('Watch together, in sync.');
  await owner.goto('/');
  await shot(owner, 'landing');

  const started = Date.now();
  await signIn(owner);
  // No LIBRARY_ROOT on the stand: the admin has no library.
  expect(await me(owner)).toMatchObject({ me: { level: 'owner', admin: true, library: false }, signIn: 'ok' });

  const roomName = `E2E room ${started}`;
  await owner.getByLabel('Room name…').fill(roomName);
  await owner.getByRole('button', { name: 'Create room' }).click();
  await expect(owner.getByRole('heading', { name: roomName })).toBeVisible();
  await expect(owner.getByText('Connected')).toBeVisible();
  const roomId = new URL(owner.url()).pathname.split('/').pop()!;

  await owner.getByLabel('Message…').fill('hello from e2e');
  await owner.getByRole('button', { name: 'Send' }).click();
  await expect(owner.getByText('hello from e2e')).toBeVisible();

  const info = (await (await owner.request.get(`/api/rooms/${roomId}`)).json()) as { room: { invite: { token: string } } };
  const token = info.room.invite.token;

  // Library off: no button, and the route is not there.
  await expect(owner.getByRole('button', { name: 'Library' })).toHaveCount(0);
  expect((await owner.request.get('/api/library')).status()).toBe(404);
  await shot(owner, 'room-empty');

  await owner.getByRole('button', { name: 'Sample clip' }).click();
  await expect.poll(() => source(owner)).toMatch(/\/sample\/sample\.webm$/);
  const sample = await owner.request.get('/sample/sample.webm', { headers: { range: 'bytes=0-99' } });
  expect(sample.status()).toBe(206);
  await shot(owner, 'room');

  // The guest: a fresh browser, no account.
  const guestCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const guest = await guestCtx.newPage();
  await guest.goto(`/join/${token}`);
  await expect(guest.getByRole('heading', { name: roomName })).toBeVisible();
  await shot(guest, 'join');
  await guest.getByLabel('Your name').fill('Ola');
  await guest.getByRole('button', { name: 'Join the room' }).click();
  await expect(guest).toHaveURL(new RegExp(`/watch/${roomId}$`));
  await expect(guest.getByText('hello from e2e')).toBeVisible();
  await expect(guest.getByText('Connected')).toBeVisible();

  // AC5: play, pause and seek on one side; the other is within 1.5 s within 3 s.
  await expect.poll(() => source(guest)).toMatch(/\/sample\/sample\.webm$/);
  // The player's play/pause toggle (its name follows the state).
  const toggle = owner.getByRole('region', { name: /^Video Player/ }).getByRole('button', { name: /^(Play|Pause)$/ });
  await toggle.click();
  // Wait until the owner's playhead has really moved, so the guest has something to follow.
  await expect.poll(() => position(owner), { timeout: 30_000 }).toBeGreaterThan(1);
  await inSync(owner, guest, true);
  // The player hides its controls while playing; a pointer over it brings them back.
  const stage = owner.getByRole('region', { name: /^Video Player/ });
  await stage.hover();
  await toggle.click();
  await inSync(owner, guest, false);
  await stage.hover();
  const slider = owner.getByRole('slider', { name: 'Seek' });
  const box = (await slider.boundingBox())!;
  await owner.mouse.click(box.x + box.width * 0.7, box.y + box.height / 2);
  await expect.poll(() => position(owner)).toBeGreaterThan(15);
  await inSync(owner, guest, false);

  await guest.getByLabel('Message…').fill('hi from the guest');
  await guest.getByRole('button', { name: 'Send' }).click();
  await expect(owner.getByText('hi from the guest')).toBeVisible();
  await expect(owner.locator('[data-person="Ola"]')).toBeVisible();

  // Reactions reach the other side.
  await guest.getByRole('button', { name: 'React 🍿' }).count().then(async (n) => {
    if (n) {
      await guest.getByRole('button', { name: 'React 🍿' }).click();
      await expect(owner.locator('[data-reaction="🍿"]').first()).toBeAttached();
    }
  });
  await shot(guest, 'guest-room');

  // The guest is kept to its room: no account routes, no other room.
  expect((await guest.request.get('/api/rooms')).status()).toBe(401);
  expect((await guest.request.get('/api/watch/not-this-room')).status()).toBe(410);
  expect((await guest.request.get('/api/library')).status()).toBe(401);

  // The owner turns the link off: the guest is out at once.
  await owner.getByRole('button', { name: 'Room access' }).click();
  await expect(owner.getByRole('combobox', { name: 'New link works for' })).toBeVisible();
  await shot(owner, 'access');
  await owner.getByRole('button', { name: 'Turn off link' }).click();
  await expect(guest.getByRole('heading', { name: 'This link no longer works' })).toBeVisible({ timeout: 15_000 });

  // Back to the dashboard and out.
  await owner.getByRole('link', { name: 'sync-Watch' }).click();
  await expect(owner.getByRole('heading', { name: 'What’s on' })).toBeVisible();
  await shot(owner, 'dashboard');
  // Admin (level owner): deleting a room asks through the confirm() dialog, not window.confirm.
  await owner.goto('/admin');
  await owner.getByRole('button', { name: 'Delete room' }).first().click();
  await expect(owner.getByRole('dialog')).toBeVisible();
  await shot(owner, 'admin-confirm');
  await owner.getByRole('button', { name: 'Cancel' }).click();
  await expect(owner.getByRole('dialog')).toHaveCount(0);
  await owner.goto('/');
  await expect(owner.getByRole('heading', { name: 'What’s on' })).toBeVisible();
  // The theme toggle (system → light → dark) really repaints, and the choice survives a reload.
  const bg = () => owner.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await owner.getByRole('button', { name: 'Theme: system' }).click();
  expect(await bg()).toBe('rgb(246, 246, 248)');
  await owner.getByRole('button', { name: 'Theme: light' }).click();
  expect(await bg()).toBe('rgb(10, 10, 11)');
  await owner.reload();
  expect(await bg()).toBe('rgb(10, 10, 11)');
  await owner.getByRole('button', { name: 'Theme: dark' }).click();
  await owner.getByRole('button', { name: 'Log out' }).click();
  await expect(owner.getByRole('heading', { name: 'Watch together, in sync.' })).toBeVisible();
  expect((await me(owner)).me).toBeNull();
});
