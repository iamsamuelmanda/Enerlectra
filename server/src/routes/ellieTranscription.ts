import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const AUDIO_TYPES = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav']);

async function readAudio(req: Request): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += part.length;
    if (total > MAX_AUDIO_BYTES) {
      const error = new Error('AUDIO_TOO_LARGE');
      error.name = 'PayloadTooLargeError';
      throw error;
    }
    chunks.push(part);
  }
  return Buffer.concat(chunks, total);
}

export function createEllieTranscriptionRouter(db: SupabaseClient) {
  const router = Router();
  const resolver = createTenantContextResolver(db);

  router.post('/transcribe', async (req, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
          ? req.headers.authorization.slice(7).trim() : '',
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.header('x-request-id') || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('recommendation.generate')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'recommendation.generate' });
      }

      const apiKey = process.env.DEEPGRAM_API_KEY;
      if (!apiKey) return res.status(503).json({ error: 'Voice transcription is not configured yet', code: 'TRANSCRIPTION_NOT_CONFIGURED' });

      const rawContentType = String(req.headers['content-type'] || '');
      const mimeType = rawContentType.split(';')[0].trim().toLowerCase();
      if (!rawContentType.toLowerCase().startsWith('audio/') || !AUDIO_TYPES.has(mimeType)) {
        return res.status(415).json({ error: 'Unsupported audio format', code: 'UNSUPPORTED_AUDIO_TYPE' });
      }
      const declaredLength = Number(req.headers['content-length'] || 0);
      if (declaredLength > MAX_AUDIO_BYTES) return res.status(413).json({ error: 'Recording is too large. Please record a shorter message.', code: 'AUDIO_TOO_LARGE' });

      const audio = await readAudio(req);
      if (!audio.length) return res.status(400).json({ error: 'No audio was received', code: 'EMPTY_AUDIO' });

      const query = new URLSearchParams({ model: 'nova-3', smart_format: 'true', punctuate: 'true' });
      const upstream = await fetch('https://api.deepgram.com/v1/listen?' + query.toString(), {
        method: 'POST',
        headers: { Authorization: 'Token ' + apiKey, 'Content-Type': mimeType },
        body: new Uint8Array(audio),
        signal: AbortSignal.timeout(45_000),
      });
      if (!upstream.ok) {
        const providerCode = upstream.status;
        console.error(JSON.stringify({ event: 'ellie_transcription_provider_failed', provider: 'deepgram', status: providerCode, organizationId: tenant.organizationId, correlationId: tenant.correlationId }));
        if (providerCode === 401 || providerCode === 403) return res.status(503).json({ error: 'Voice transcription is temporarily unavailable. Please try typing your message.', code: 'TRANSCRIPTION_PROVIDER_AUTH_FAILED' });
        if (providerCode === 429) return res.status(503).json({ error: 'Voice transcription is busy. Please try again shortly.', code: 'TRANSCRIPTION_RATE_LIMITED' });
        return res.status(502).json({ error: 'We could not transcribe that recording. Please try again.', code: 'TRANSCRIPTION_PROVIDER_FAILED' });
      }
      const payload = await upstream.json() as any;
      const alternative = payload?.results?.channels?.[0]?.alternatives?.[0];
      const transcript = typeof alternative?.transcript === 'string' ? alternative.transcript.trim() : '';
      if (!transcript) return res.status(422).json({ error: 'We could not hear clear speech in that recording. Please try again or type your message.', code: 'NO_SPEECH_DETECTED' });
      return res.json({
        transcript,
        confidence: typeof alternative?.confidence === 'number' ? alternative.confidence : null,
        provider: 'deepgram',
        model: 'nova-3',
      });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      if (error instanceof Error && error.name === 'PayloadTooLargeError') return res.status(413).json({ error: 'Recording is too large. Please record a shorter message.', code: 'AUDIO_TOO_LARGE' });
      if (error instanceof Error && error.name === 'TimeoutError') return res.status(504).json({ error: 'Transcription took too long. Please try again.', code: 'TRANSCRIPTION_TIMEOUT' });
      console.error(JSON.stringify({ event: 'ellie_transcription_failed', message: error instanceof Error ? error.message : 'unknown' }));
      return res.status(500).json({ error: 'Voice transcription failed. Please try again.', code: 'TRANSCRIPTION_FAILED' });
    }
  });
  return router;
}
