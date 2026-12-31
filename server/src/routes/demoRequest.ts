import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { createHash } from 'node:crypto';
import { resendClient } from '../services/marketFollow.js';

export function createDemoRequestRouter(overrideLimit?:import('express').RequestHandler) {
const demoRequest = Router();
const limit = overrideLimit ?? rateLimit({ windowMs: 3600000, limit: 8, legacyHeaders: false, standardHeaders: true,
  keyGenerator: req => String(req.header('x-vercel-forwarded-for') || req.ip || 'unknown').split(',')[0].trim().slice(0,64) });

demoRequest.post('/', limit, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!req.is('application/json') || !['https://enerlectra.com','https://www.enerlectra.com'].includes(req.get('origin') || ''))
    return res.sendStatus(403);
  const field = (key: string) => typeof req.body?.[key] === 'string' ? String(req.body[key]).trim() : '';
  const name = field('name'), company = field('company'), email = field('email');
  const phone = field('phone'), date = field('date');
  if (field('website') || !name || !company || [name,company].some(v => v.length > 120 || /[\x00-\x1f\x7f]/.test(v))
    || email.length > 254 || !/^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)
    || (phone && (!/^[+() 0-9.-]{6,30}$/.test(phone) || phone.replace(/\D/g,'').length < 6))
    || (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
      || new Date(date).toISOString().slice(0,10) !== date || date < new Date(Date.now()-86400000).toISOString().slice(0,10))))
    return res.sendStatus(400);
  const apiKey = process.env.RESEND_API_KEY?.trim(), from = process.env.MARKET_FOLLOW_FROM?.trim();
  if (!apiKey || !from) return res.sendStatus(503);
  const text = ['Demo request from enerlectra.com', 'Name: '+name, 'Company: '+company, 'Work email: '+email,
    'Phone: '+(phone || 'Not provided'), 'Preferred date: '+(date || 'Flexible')].join('\n');
  const key = createHash('sha256').update(text + Math.floor(Date.now()/300000)).digest('hex');
  try {
    const result = await resendClient({apiKey})('POST','/emails',{
      from, to:['hello@enerlectra.com'], reply_to:email, subject:'Enerlectra demo request', text
    }, 'demo-'+key);
    if (result.status >= 200 && result.status < 300 && result.body.id)
      return res.status(202).json({accepted:true});
  } catch { /* Never log prospect details. */ }
  return res.sendStatus(503);
});

return demoRequest;
}
