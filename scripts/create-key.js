import { createClient } from "@libsql/client";
import crypto from "crypto";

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
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method tidak diizinkan." });
  }

  try {
    const label = String(req.body?.label || "Pengguna Gratis").trim().slice(0, 40) || "Pengguna Gratis";
    const userId = `usr_${crypto.randomBytes(8).toString("hex")}`;
    const rawKey = `na_${crypto.randomBytes(20).toString("hex")}`;
    const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");

    const db = getDb();
    await initDb(db);

    await db.execute({
      sql: "INSERT INTO api_keys (key_hash, user_id, label) VALUES (?, ?, ?)",
      args: [keyHash, userId, label],
    });

    return res.status(201).json({
      api_key: rawKey,
      user_id: userId,
      label,
      message: "Simpan API key ini sekarang, karena hanya ditampilkan sekali.",
    });
  } catch (err) {
    console.error("Create key error:", err.message);
    return res.status(500).json({ error: "Gagal membuat API key baru." });
  }
}
