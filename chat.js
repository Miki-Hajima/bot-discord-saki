import { GoogleGenAI } from '@google/genai';
import { BOT_SYSTEM_PROMPT } from './config.js';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
});

const MAX_HISTORY = 20;
const channelMemory = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function clearChannelMemory(channelId) {
  channelMemory.delete(channelId);
}

function cleanReplyText(text, username) {
  const cleaned = text
    .replace(/(?:\s*เย้\s*✨+|(?<=\s)เย้!?\s*💕?)$/gu, '')
    .trim();

  if (!cleaned) {
    return `แง~ ${username} ซากิเบลอไปนิด ลองพิมพ์ใหม่อีกทีได้ไหมค้าบ`;
  }

  return cleaned.slice(0, 1990);
}

async function callGeminiWithRetry(contents, systemInstruction, temperature = 0.85) {
  const models = ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'];

  for (const model of models) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await ai.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction,
            temperature,
          },
        });
      } catch (err) {
        const status = err?.status ?? err?.error?.code;
        const isTransient = status === 503 || status === 429 || status === 500;
        if (!isTransient || attempt === 3) break;
        await sleep(500 * attempt);
      }
    }
  }

  return null;
}

export async function detectMoodEmoji(text) {
  const fallback = '💬';
  try {
    const response = await callGeminiWithRetry(
      [{ role: 'user', parts: [{ text }] }],
      'ตอบกลับด้วย Emoji เพียง 1 ตัวที่ตรงกับอารมณ์ของข้อความนี้ ห้ามมีตัวอักษรอื่น',
      0.2
    );
    const emoji = response?.text?.trim();
    return emoji ? emoji.slice(0, 8) : fallback;
  } catch {
    return fallback;
  }
}

export async function generateChatReply({ channelId, username, userText }) {
  const history = channelMemory.get(channelId) || [];

  const contents = [
    ...history,
    {
      role: 'user',
      parts: [
        {
          text: `[ชื่อเล่นของคนคุยคนนี้: ${username}] ${username} พูดว่า: ${userText}`,
        },
      ],
    },
  ];

  const response = await callGeminiWithRetry(contents, BOT_SYSTEM_PROMPT, 0.85);

  if (!response) {
    return `แง~ ${username} ตอนนี้ฝั่งระบบ AI คนแน่นนิดหน่อย ลองทักซากิใหม่อีกทีนะค้าบ`;
  }

  const rawReply =
    response.text?.trim() ||
    `แง~ ${username} เมื่อกี้ซากิเบลอไปนิด ลองพิมพ์ใหม่อีกทีได้ไหมค้าบ`;

  const replyText = cleanReplyText(rawReply, username);

  history.push(
    {
      role: 'user',
      parts: [{ text: `[ชื่อเล่นของคนคุยคนนี้: ${username}] ${username}: ${userText}` }],
    },
    {
      role: 'model',
      parts: [{ text: replyText }],
    }
  );

  if (history.length > MAX_HISTORY) {
    history.splice(0, history.length - MAX_HISTORY);
  }
  channelMemory.set(channelId, history);

  return replyText;
}