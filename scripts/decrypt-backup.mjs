// Läser en krypterad säkerhetskopia från backup-private.yml.
//
//   node scripts/decrypt-backup.mjs <fil.enc.json> [privat-nyckel.pem]
//
// Den privata nyckeln letas annars upp i ~/.tipset-backup-key.pem. Skriver två filer
// bredvid kopian:
//   <namn>.json         hela innehållet (säsonger, spelare, tips)
//   <namn>.restore.sql  klistras in i Supabase → SQL Editor för att lägga tillbaka allt.
//                       Rader som redan finns lämnas orörda (on conflict do nothing).
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { privateDecrypt, createDecipheriv, constants, randomBytes } from "node:crypto";

const [file, keyPath = join(homedir(), ".tipset-backup-key.pem")] = process.argv.slice(2);
if (!file) {
  console.error("Användning: node scripts/decrypt-backup.mjs <fil.enc.json> [privat-nyckel.pem]");
  process.exit(1);
}

const env = JSON.parse(await readFile(file, "utf8"));
if (env.format !== 1) throw new Error("Okänt format.");
const privateKey = await readFile(keyPath, "utf8");
const aesKey = privateDecrypt(
  { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
  Buffer.from(env.key, "base64")
);
const decipher = createDecipheriv("aes-256-gcm", aesKey, Buffer.from(env.iv, "base64"));
decipher.setAuthTag(Buffer.from(env.tag, "base64"));
const plain = gunzipSync(Buffer.concat([decipher.update(Buffer.from(env.data, "base64")), decipher.final()]));
const dump = JSON.parse(plain.toString("utf8"));

const base = file.replace(/\.enc\.json$/, "");
await writeFile(`${base}.json`, JSON.stringify(dump, null, 2));

// SQL: JSON:en bäddas in med en slumpad dollar-avgränsare så att innehållet aldrig kan bryta ut.
const tag = `j${randomBytes(6).toString("hex")}`;
const lit = (rows) => `$${tag}$${JSON.stringify(rows)}$${tag}$::jsonb`;
const sql = `-- Återställning av säkerhetskopia från ${dump.exportedAt}
-- ${dump.seasons.length} säsonger, ${dump.players.length} spelare, ${dump.picks.length} tips.
-- Klistra in i Supabase → SQL Editor och kör. Befintliga rader lämnas orörda.
begin;
insert into public.seasons select * from jsonb_populate_recordset(null::public.seasons, ${lit(dump.seasons)})
  on conflict (year) do nothing;
insert into public.players select * from jsonb_populate_recordset(null::public.players, ${lit(dump.players)})
  on conflict do nothing;
insert into public.picks select * from jsonb_populate_recordset(null::public.picks, ${lit(dump.picks)})
  on conflict (player_id) do nothing;
-- Admins går bara att lägga tillbaka om deras inloggning (auth.users) fortfarande finns.
insert into public.admins select a.* from jsonb_populate_recordset(null::public.admins, ${lit(dump.admins ?? [])}) a
  where exists (select 1 from auth.users u where u.id = a.user_id)
  on conflict (user_id) do nothing;
commit;
`;
await writeFile(`${base}.restore.sql`, sql);
console.log(`Klart: ${base}.json och ${base}.restore.sql`);
console.log(`${dump.seasons.length} säsonger, ${dump.players.length} spelare, ${dump.picks.length} tips (från ${dump.exportedAt}).`);
