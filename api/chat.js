import { createClient } from "@libsql/client";
import crypto from "crypto";

const MAX_DAILY_TOKENS = 40000;

function getDb() {
  return createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
}

async function initDb(db) {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS api_keys (
      key_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      label TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS daily_usage (
      user_id TEXT NOT NULL,
      usage_date TEXT NOT NULL,
      tokens_used INTEGER DEFAULT 0,
      requests INTEGER DEFAULT 0,
      PRIMARY KEY (user_id, usage_date)
    )
  `);
}

function getTodayWIB() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
}

function hashKey(rawKey) {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

function pilihRouter(messages) {
  const teksTerakhir = String(messages[messages.length - 1]?.content || "");
  const panjang = teksTerakhir.length;
  const adaKode = /function|class|SELECT|import|export|error|debug|const|let|def /i.test(teksTerakhir);

  if (adaKode && panjang > 500) {
    return {
      tier: "berat",
      model: process.env.MODEL_BERAT || process.env.DEFAULT_MODEL,
      temperature: 0.2,
      maxTokens: 2048,
      systemPrompt: "Analisis secara mendalam, teliti, dan berikan langkah penyelesaian yang sistematis.",
    };
  }
  if (adaKode || panjang > 200) {
    return {
      tier: "sedang",
      model: process.env.MODEL_SEDANG || process.env.DEFAULT_MODEL,
      temperature: 0.5,
      maxTokens: 2048,
      systemPrompt: "Berikan jawaban yang jelas, terstruktur, dan langsung ke inti masalah.",
    };
  }
  return {
    tier: "ringan",
    model: process.env.MODEL_RINGAN || process.env.DEFAULT_MODEL,
    temperature: 0.7,
    maxTokens: 1500,
    systemPrompt: "Jawab secara singkat, padat, dan santai.",
  };
}

function bersihkanJsonMarkdown(text) {
  const trimmed = String(text || "").trim();
  return trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method tidak diizinkan." });
  }

  try {
    const authHeader = req.headers.authorization || "";
    const clientKey = authHeader.replace("Bearer ", "").trim();
    if (!clientKey) {
      return res.status(401).json({ error: "API key wajib diisi." });
    }

    const db = getDb();
    await initDb(db);

    const keyHash = hashKey(clientKey);
    const keyRow = await db.execute({
      sql: "SELECT user_id FROM api_keys WHERE key_hash = ?",
      args: [keyHash],
    });

    if (keyRow.rows.length === 0) {
      return res.status(401).json({ error: "API key tidak valid." });
    }

    const userId = keyRow.rows[0].user_id;
    const today = getTodayWIB();

    const usageRow = await db.execute({
      sql: "SELECT tokens_used FROM daily_usage WHERE user_id = ? AND usage_date = ?",
      args: [userId, today],
    });

    const tokensUsed = usageRow.rows.length > 0 ? Number(usageRow.rows[0].tokens_used) : 0;
    const remaining = MAX_DAILY_TOKENS - tokensUsed;

    if (remaining <= 0) {
      return res.status(429).json({
        error: `Kuota harian ${MAX_DAILY_TOKENS} token sudah habis. Silakan tunggu reset jam 00:00 WIB.`,
        tokens_used: tokensUsed,
        limit: MAX_DAILY_TOKENS,
      });
    }

    const { messages, model, response_format, max_tokens } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "Format messages tidak valid." });
    }

    const routing = !model || model === "auto-hemat"
      ? pilihRouter(messages)
      : {
          tier: "manual",
          model,
          temperature: 0.7,
          maxTokens: 2048,
          systemPrompt: null,
        };

    const mintaJson = Boolean(response_format);
    let messagesFinal = messages;

    if (mintaJson) {
      messagesFinal = [
        {
          role: "system",
          content: "Balas HANYA dengan JSON yang valid. Jangan tambahkan teks pembuka, penutup, atau blok markdown ```json.",
        },
        ...messages,
      ];
    } else if (routing.systemPrompt) {
      messagesFinal = [{ role: "system", content: routing.systemPrompt }, ...messages];
    }

    const targetMaxTokens = Math.max(Number(max_tokens) || 0, routing.maxTokens);

    const bodyGroq = {
      model: routing.model,
      messages: messagesFinal,
      temperature: mintaJson ? 0.2 : routing.temperature,
      max_tokens: Math.min(remaining, targetMaxTokens),
    };

    const response = await fetch(process.env.PROVIDER_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.PROVIDER_API_KEY}`,
      },
      body: JSON.stringify(bodyGroq),
    });

    const data = await response.json();
    let isiJawaban = data?.choices?.[0]?.message?.content?.trim();

    if (mintaJson && isiJawaban) {
      isiJawaban = bersihkanJsonMarkdown(isiJawaban);
      data.choices[0].message.content = isiJawaban;
    }

    // Jangan potong kuota kalau respons error atau jawabannya kosong
    if (response.ok && isiJawaban) {
      const spentTokens = Number(data?.usage?.total_tokens || 0);
      await db.execute({
        sql: `
          INSERT INTO daily_usage (user_id, usage_date, tokens_used, requests)
          VALUES (?, ?, ?, 1)
          ON CONFLICT(user_id, usage_date) DO UPDATE SET
            tokens_used = tokens_used + excluded.tokens_used,
            requests = requests + 1
        `,
        args: [userId, today, spentTokens],
      });
    }

    res.setHeader("X-Router-Tier", routing.tier);
    res.setHeader("X-Router-Model", routing.model);

    return res.status(response.status).json(data);
  } catch (err) {
    console.error("Chat error:", err.message);
    return res.status(500).json({ error: "Terjadi kesalahan pada server." });
  }
}
