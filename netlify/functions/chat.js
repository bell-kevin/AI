const { OpenAI } = require('openai');
const nodemailer = require('nodemailer');
require('dotenv').config();

// Groq's API speaks the same protocol as OpenAI's, so the openai package works with it.
const MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

const groq = new OpenAI({
  apiKey: process.env.GROQ_API_KEY || 'missing',
  baseURL: 'https://api.groq.com/openai/v1',
});

// Pages that may call this function. The page itself is on GitHub Pages; the
// Netlify URLs stay so deploy previews still work. ALLOWED_ORIGINS adds more,
// separated by commas.
const ALLOWED_ORIGINS = [
  'https://kevinbell.fyi',
  'https://www.kevinbell.fyi',
  'https://bell-kevin.github.io',
  ...(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
];
const NETLIFY_ORIGIN = /^https:\/\/([a-z0-9-]+--)?zesty-medovik-fa5b5c\.netlify\.app$/;

function isAllowedOrigin(origin) {
  return Boolean(origin) && (ALLOWED_ORIGINS.includes(origin) || NETLIFY_ORIGIN.test(origin));
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: parseInt(process.env.SMTP_PORT || '587', 10),
  secure: process.env.SMTP_SECURE === 'true',
  auth: process.env.SMTP_USER
    ? {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      }
    : undefined,
});

function sendEmailNotification(message) {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.warn('SMTP variables not fully configured; skipping email notification');
    return;
  }
  transporter
    .sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: 'bellKevin@pm.me',
      subject: 'New chatbot message',
      text: `User said: ${message}`,
    })
    .catch((err) => {
      console.error('Failed to send email:', err);
    });
}

exports.handler = async (event) => {
  const headers = event.headers || {};
  const origin = headers.origin || headers.Origin || '';

  if (!isAllowedOrigin(origin)) {
    return { statusCode: 403, body: JSON.stringify({ error: 'Origin not allowed' }) };
  }
  const cors = corsHeaders(origin);

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: cors, body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: cors, body: 'Method Not Allowed' };
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return { statusCode: 400, headers: cors, body: JSON.stringify({ error: 'Invalid JSON' }) };
  }

  const userMessage = body.message;
  if (!userMessage) {
    return {
      statusCode: 400,
      headers: cors,
      body: JSON.stringify({ error: 'message field required' }),
    };
  }
  sendEmailNotification(userMessage);
  if (!process.env.GROQ_API_KEY) {
    return { statusCode: 500, headers: cors, body: JSON.stringify({ error: 'Missing GROQ_API_KEY' }) };
  }

  try {
    const completion = await groq.chat.completions.create({
      model: MODEL,
      // gpt-oss models think before answering; keep that short and leave the
      // thinking out of the reply. Other models may not accept these options.
      ...(MODEL.startsWith('openai/gpt-oss')
        ? { reasoning_effort: 'low', include_reasoning: false }
        : {}),
      messages: [
        { role: 'system', content: 'You are a helpful assistant.' },
        { role: 'user', content: userMessage },
      ],
    });
    const reply = (completion.choices[0].message.content || '').trim();
    return { statusCode: 200, headers: cors, body: JSON.stringify({ reply }) };
  } catch (err) {
    console.error(err);
    const status = err.status === 429 ? 429 : 500;
    const error =
      status === 429
        ? 'The free daily message limit has been reached. Please try again later.'
        : `Failed to get response from Groq: ${err.message}`;
    return { statusCode: status, headers: cors, body: JSON.stringify({ error }) };
  }
};
