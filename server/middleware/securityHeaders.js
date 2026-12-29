/**
 * Baseline headers for an API that serves JSON and user-uploaded images. No CSP here: the web app
 * sets its own (next_app/src/lib/csp.ts) and this origin renders no pages.
 */
function securityHeaders(req, res, next) {
  res.set({
    // Uploaded files must never be re-interpreted as HTML or script.
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
  });
  // This host only: the parent domain may be shared (duckdns.org).
  if (process.env.NODE_ENV === 'production') res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
}

module.exports = { securityHeaders };
