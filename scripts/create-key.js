import crypto from "crypto";

const userId = process.argv[2] || "user-001";
const label = process.argv[3] || "Pengguna Gratis";

const rawKey = `na_${crypto.randomBytes(24).toString("hex")}`;
const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");

console.log("=== SIMPAN API KEY INI (Hanya tampil sekali) ===");
console.log("API Key:", rawKey);
console.log("");
console.log("=== JALANKAN QUERY INI DI TURSO ===");
console.log(
  `INSERT INTO api_keys (key_hash, user_id, label) VALUES ('${keyHash}', '${userId}', '${label}');`
);
