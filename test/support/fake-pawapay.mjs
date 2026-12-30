export const SANDBOX_TOKEN = 'sandbox-token-for-tests-only-0123456789';

// Follows the v2 deposit API and the documented Zambian sandbox numbers.
export function fakePawapay({ signedRequestsOnly = false } = {}) {
  const FAILURES = { '260973456039': 'PAYMENT_NOT_APPROVED', '260973456049': 'INSUFFICIENT_BALANCE', '260763456029': 'PAYER_NOT_FOUND', '260953456704': 'INSUFFICIENT_BALANCE' };
  const deposits = new Map();
  const calls = [];
  const state = { failInitiationWith500: false, overrideAmount: null };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    calls.push({ method: init.method ?? 'GET', path: u.pathname + u.search, host: u.host, body: init.body ? JSON.parse(init.body) : null, auth: init.headers?.authorization });
    if (init.headers?.authorization !== 'Bearer ' + SANDBOX_TOKEN) return json(401, { failureReason: { failureCode: 'AUTHENTICATION_ERROR' } });
    if (u.pathname === '/v2/active-conf') {
      return json(200, { companyName: 'Test Operator', signatureConfiguration: { signedRequestsOnly, signedCallbacks: false }, countries: [{ country: 'ZMB', providers: [
        { provider: 'MTN_MOMO_ZMB', currencies: [{ currency: 'ZMW' }] }, { provider: 'AIRTEL_OAPI_ZMB', currencies: [{ currency: 'ZMW' }] }, { provider: 'ZAMTEL_ZMB', currencies: [{ currency: 'ZMW' }] },
      ] }] });
    }
    if (u.pathname === '/v2/deposits' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      if (state.failInitiationWith500) { deposits.set(body.depositId, { ...body, status: 'ACCEPTED' }); return json(500, { status: 'REJECTED', failureReason: { failureCode: 'UNKNOWN_ERROR' } }); }
      if (deposits.has(body.depositId)) return json(200, { depositId: body.depositId, status: 'DUPLICATE_IGNORED' });
      if (!/^260[0-9]{9}$/.test(body.payer.accountDetails.phoneNumber)) return json(400, { depositId: body.depositId, status: 'REJECTED', failureReason: { failureCode: 'INVALID_PHONE_NUMBER' } });
      deposits.set(body.depositId, { ...body, status: 'ACCEPTED', checks: 0 });
      return json(200, { depositId: body.depositId, status: 'ACCEPTED', nextStep: 'FINAL_STATUS', created: new Date().toISOString() });
    }
    const match = u.pathname.match(/^\/v2\/deposits\/([0-9a-f-]+)$/);
    if (match) {
      const d = deposits.get(match[1]);
      if (!d) return json(200, { status: 'NOT_FOUND' });
      const phone = d.payer.accountDetails.phoneNumber;
      // First look: still processing. After that: final, as the sandbox does.
      const status = d.checks++ === 0 ? 'PROCESSING' : FAILURES[phone] ? 'FAILED' : 'COMPLETED';
      return json(200, { status: 'FOUND', data: {
        depositId: d.depositId, status, amount: state.overrideAmount ?? d.amount, currency: d.currency, country: 'ZMB',
        payer: d.payer, created: new Date().toISOString(),
        ...(status === 'COMPLETED' ? { providerTransactionId: 'ptx-' + d.depositId.slice(0, 8) } : {}),
        ...(status === 'FAILED' ? { failureReason: { failureCode: FAILURES[phone], failureMessage: 'sandbox' } } : {}),
      } });
    }
    return json(404, {});
  }
  return { fetchImpl, deposits, calls, state };
}

