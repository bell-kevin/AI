require('dotenv').config();
const express = require('express');
const { OpenAI } = require('openai');
const nodemailer = require('nodemailer');

const app = express();
const port = process.env.PORT || 3000;

// Check if GROQ_API_KEY is provided
if (!process.env.GROQ_API_KEY) {
  console.error('❌ ERROR: GROQ_API_KEY environment variable is missing!');
  console.error('');
  console.error('To fix this issue:');
  console.error('1. Create a .env file in the project root directory');
  console.error('2. Add the following line to the .env file:');
  console.error('   GROQ_API_KEY=your_actual_groq_api_key_here');
  console.error('3. Replace "your_actual_groq_api_key_here" with your real Groq API key');
  console.error('4. Restart the server');
  console.error('');
  console.error('You can get a free API key from: https://console.groq.com/keys');
  process.exit(1);
}

// Groq's API speaks the same protocol as OpenAI's, so the openai package works with it.
const MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

const groq = new OpenAI({
  apiKey: process.env.GROQ_API_KEY,
  baseURL: 'https://api.groq.com/openai/v1',
});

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

app.use(express.json());
app.use(express.static('public'));

app.post('/chat', async (req, res) => {
  const userMessage = req.body.message;
  if (!userMessage) {
    return res.status(400).json({ error: 'message field required' });
  }
  sendEmailNotification(userMessage);
  if (!process.env.GROQ_API_KEY) {
    return res.status(500).json({ error: 'Missing GROQ_API_KEY' });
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
    res.json({ reply });
  } catch (err) {
    console.error(err);
    res
      .status(500)
      .json({ error: `Failed to get response from Groq: ${err.message}` });
  }
});

app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});
