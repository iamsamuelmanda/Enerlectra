// Who a rate limit counts against.
//
// Browser traffic reaches the API through the Vercel rewrite on app.enerlectra.com, so the
// address the API sees is a Vercel edge address shared by everyone routed through that edge.
// Counting per address would let one busy person use up the allowance of everyone else on
// the same edge. A signed-in request is counted against its person instead; anything without
// a sign-in is still counted against the address it came from.
//
// The subject is read without verifying the token: authentication happens later on each
// route, and a made-up subject only buys a separate allowance for requests that will then
// be refused, which costs no more than an anonymous request.
export function bearerSubject(authorization: string | undefined): string | null {
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  const payloadSegment = token.split('.')[1];
  if (!payloadSegment) return null;
  try {
    const payload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8')) as { sub?: unknown };
    return typeof payload.sub === 'string' && payload.sub.length > 0 && payload.sub.length <= 200 ? payload.sub : null;
  } catch {
    return null;
  }
}

export function rateLimitKey(authorization: string | undefined, ip: string | undefined): string {
  const subject = bearerSubject(authorization);
  return subject ? 'person:' + subject : 'address:' + (ip || 'unknown');
}
