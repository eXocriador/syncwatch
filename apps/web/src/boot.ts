// The server puts who is asking into index.html (apps/api/src/server.ts `bootTag`): known before the first frame.
export interface Me {
  id: string;
  name: string;
  email: string;
  level: 'owner' | 'admin' | 'member';
  admin: boolean;
  library: boolean;
}

export interface Boot {
  me: Me | null;
  guest: { id: string; name: string; roomId: string } | null;
  signIn: 'ok' | 'unavailable';
  /** Which sign-in form to draw: the admin token, or a button to the identity provider. */
  auth: { mode: 'token' } | { mode: 'oidc'; label: string; start: string };
}

function read(): Boot {
  try {
    const raw = document.getElementById('boot')?.textContent;
    if (raw) return JSON.parse(raw) as Boot;
  } catch {
    /* falls through to signed out */
  }
  return { me: null, guest: null, signIn: 'ok', auth: { mode: 'token' } };
}

export const boot: Boot = read();
