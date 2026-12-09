import type { Env } from './env.js';

// The app's own security headers on every answer, so a self-hosted instance is safe without a proxy that adds them.
// A proxy may replace them; it must then allow at least what the page needs here.

const VIDEO_FRAMES = ['https://www.youtube-nocookie.com', 'https://www.youtube.com', 'https://player.vimeo.com'];

export function contentSecurityPolicy(env: Pick<Env, 'auth' | 'csp'>): string {
  const formAction = ["'self'", ...(env.auth.mode === 'oidc' ? [new URL(env.auth.issuer).origin] : [])];
  return [
    "default-src 'self'",
    // The player's Google Cast button loads the Cast sender from gstatic.
    ['script-src', "'self'", 'https://www.gstatic.com/cv/js/sender/', ...env.csp.scriptSrc].join(' '),
    // Player and toasts set inline styles.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    // A room plays any http(s) video and its subtitles; voice and sync go over the same origin.
    "media-src 'self' blob: https: http:",
    "connect-src 'self' https: http:",
    ['frame-src', ...VIDEO_FRAMES, ...env.csp.frameSrc].join(' '),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    ['form-action', ...formAction].join(' '),
  ].join('; ');
}

export function securityHeaders(env: Pick<Env, 'auth' | 'csp'>): Record<string, string> {
  return {
    'content-security-policy': contentSecurityPolicy(env),
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(self), payment=(), usb=()',
    'cross-origin-opener-policy': 'same-origin',
  };
}
