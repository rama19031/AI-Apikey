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

function getLast7DaysWIB() {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    days.push(d.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }));
  }
  return days;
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
      sql: "SELECT user_id, label, created_at FROM api_keys WHERE key_hash = ?",
      args: [keyHash],
    });

    if (keyRow.rows.length === 0) {
      return res.status(401).json({ error: "API key tidak ditemukan." });
    }

    const userId = keyRow.rows[0].user_id;
    const days = getLast7DaysWIB();
    const today = days[days.length - 1];

    const allRows = await db.execute({
      sql: "SELECT usage_date, tokens_used, requests FROM daily_usage WHERE user_id = ?",
      args: [userId],
    });

    const usageMap = {};
    let totalTokensAllTime = 0;
    let totalRequestsAllTime = 0;

    for (const r of allRows.rows) {
      const t = Number(r.tokens_used || 0);
      const q = Number(r.requests || 0);
      usageMap[r.usage_date] = { tokens: t, requests: q };
      totalTokensAllTime += t;
      totalRequestsAllTime += q;
    }

    const todayUsage = usageMap[today] || { tokens: 0, requests: 0 };
    const history = days.map((date) => ({
      date: date.slice(5),
      tokens: usageMap[date]?.tokens || 0,
      requests: usageMap[date]?.requests || 0,
    }));

    return res.status(200).json({
      date: today,
      user_id: userId,
      label: keyRow.rows[0].label || "Pengguna",
      created_at: keyRow.rows[0].created_at || "-",
      tokens_used: todayUsage.tokens,
      tokens_remaining: Math.max(0, MAX_DAILY_TOKENS - todayUsage.tokens),
      limit: MAX_DAILY_TOKENS,
      requests: todayUsage.requests,
      total_tokens_all_time: totalTokensAllTime,
      total_requests_all_time: totalRequestsAllTime,
      history,
    });
  } catch (err) {
    console.error("Usage error:", err.message);
    return res.status(500).json({ error: "Gagal mengambil data pemakaian." });
  }
}
