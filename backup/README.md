# Privat säkerhetskopia

`.github/workflows/backup-private.yml` kopierar hela databasen varje dag (säsonger, spelare
med sina personliga länkar som hash, tips – även medan tipsperioden är öppen). Kopian
krypteras med `backup-public-key.pem` och sparas som artefakt i 90 dagar under
**Actions → Privat säkerhetskopia**.

- Den privata nyckeln finns bara hos admin (`~/.tipset-backup-key.pem`). Utan den går
  kopiorna inte att läsa – spara en kopia av den på ett säkert ställe.
- Hemligheten `BACKUP_KEY` i GitHub ger bara rätt att hämta kopian (via `backup_export`),
  inget annat. Hashen ligger i tabellen `backup_keys`.

## Återställa

1. Ladda ner artefakten från en körning under Actions och packa upp den.
2. `node scripts/decrypt-backup.mjs tipset-backup-….enc.json`
3. Öppna `….restore.sql` och kör den i Supabase → SQL Editor. Befintliga rader lämnas
   orörda, så den kan köras även om bara en del saknas.

Spelarnas personliga länkar fungerar som vanligt efter återställningen.

## Byta nycklar

Ny hemlighet: skapa en slumpad sträng, spara den med `gh secret set BACKUP_KEY` och lägg in
dess SHA-256 (hex) i `backup_keys`. Nytt nyckelpar: ersätt `backup-public-key.pem` – gamla
kopior kräver då fortfarande den gamla privata nyckeln.
