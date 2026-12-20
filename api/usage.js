import { createClient } from "@libsql/client";
import crypto from "crypto";

const MAX_DAILY_TOKENS = 300;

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

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method tidak diizinkan." });
  }

  try {
    const authHeader = req.headers.authorization || "";
    const clientKey = authHeader.replace("Bearer ", "").trim();
    if (!clientKey) {
      return res.status(401).json({ error: "Masukkan API key untuk melihat kuota." });
    }

    const db = getDb();
    await initDb(db);

    const keyHash = crypto.createHash("sha256").update(clientKey).digest("hex");
    const keyRow = await db.execute({
      sql: "SELECT user_id, label FROM api_keys WHERE key_hash = ?",
      args: [keyHash],
    });

    if (keyRow.rows.length === 0) {
      return res.status(401).json({ error: "API key tidak ditemukan." });
    }

    const userId = keyRow.rows[0].user_id;
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });

    const usageRow = await db.execute({
      sql: "SELECT tokens_used, requests FROM daily_usage WHERE user_id = ? AND usage_date = ?",
      args: [userId, today],
    });

    const tokensUsed = usageRow.rows.length > 0 ? Number(usageRow.rows[0].tokens_used) : 0;
    const requests = usageRow.rows.length > 0 ? Number(usageRow.rows[0].requests) : 0;

    return res.status(200).json({
      date: today,
      label: keyRow.rows[0].label || "Pengguna",
      tokens_used: tokensUsed,
      tokens_remaining: Math.max(0, MAX_DAILY_TOKENS - tokensUsed),
      limit: MAX_DAILY_TOKENS,
      requests,
    });
  } catch (err) {
    console.error("Usage error:", err.message);
    return res.status(500).json({ error: "Gagal mengambil data pemakaian." });
  }
}
