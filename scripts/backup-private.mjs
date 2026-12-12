// Privat, krypterad säkerhetskopia av hela databasen (säsonger, spelare, tips).
//
// Körs dagligen av .github/workflows/backup-private.yml. Till skillnad från
// data/picks-<år>.json (som är publik och görs först när tipsperioden har stängt) tar
// den här med allt – även tips under öppen period och spelarnas personliga länkar (som
// hashar), så att alla kan fortsätta med samma länk efter en återställning.
//
// Kopian krypteras med den publika nyckeln i backup/backup-public-key.pem. Bara den som
// har den privata nyckeln kan läsa den – se scripts/decrypt-backup.mjs.
//
//   BACKUP_KEY=... node scripts/backup-private.mjs [utmapp]
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { publicEncrypt, randomBytes, createCipheriv, constants, createHash } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.argv[2] ?? join(ROOT, "backup-out");

const config = await readFile(join(ROOT, "js", "config.js"), "utf8");
const URL = config.match(/SUPABASE_URL\s*=\s*"([^"]*)"/)?.[1];
const ANON = config.match(/SUPABASE_ANON_KEY\s*=\s*"([^"]*)"/)?.[1];
const BACKUP_KEY = process.env.BACKUP_KEY;
if (!URL || !ANON) {
  console.log("Ingen databas konfigurerad – ingen säkerhetskopia.");
  process.exit(0);
}
if (!BACKUP_KEY) {
  console.error("BACKUP_KEY saknas.");
  process.exit(1);
}

const res = await fetch(`${URL}/rest/v1/rpc/backup_export`, {
  method: "POST",
  headers: { apikey: ANON, "content-type": "application/json" },
  body: JSON.stringify({ p_key: BACKUP_KEY }),
});
if (!res.ok) throw new Error(`backup_export: HTTP ${res.status}`);
const plain = Buffer.from(await res.text(), "utf8");
const dump = JSON.parse(plain.toString("utf8"));
if (dump?.format !== 1 || !Array.isArray(dump.players)) throw new Error("Oväntat svar från backup_export.");

// Hybridkryptering: slumpad AES-256-GCM-nyckel för innehållet, RSA-OAEP för nyckeln.
const publicKey = await readFile(join(ROOT, "backup", "backup-public-key.pem"), "utf8");
const aesKey = randomBytes(32);
const iv = randomBytes(12);
const cipher = createCipheriv("aes-256-gcm", aesKey, iv);
const data = Buffer.concat([cipher.update(gzipSync(plain)), cipher.final()]);
const envelope = {
  format: 1,
  alg: "RSA-OAEP-256+A256GCM+gzip",
  created: dump.exportedAt,
  keyId: createHash("sha256").update(publicKey.trim()).digest("hex").slice(0, 16),
  key: publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, aesKey).toString("base64"),
  iv: iv.toString("base64"),
  tag: cipher.getAuthTag().toString("base64"),
  data: data.toString("base64"),
};

await mkdir(OUT, { recursive: true });
const stamp = new Date(dump.exportedAt).toISOString().slice(0, 16).replace(/[:T]/g, "-");
const file = join(OUT, `tipset-backup-${stamp}.enc.json`);
await writeFile(file, JSON.stringify(envelope));
console.log(
  `Säkerhetskopia klar: ${dump.seasons.length} säsonger, ${dump.players.length} spelare, ${dump.picks.length} tips (${Math.round(data.length / 1024)} kB krypterat).`
);
