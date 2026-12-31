-- A person's 1-100 rating of an asset. Every rating is kept (history); the newest per user counts.
CREATE TABLE IF NOT EXISTS "AssetRating" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "pack" TEXT NOT NULL,
    "weaponId" TEXT NOT NULL,
    "userId" INTEGER NOT NULL DEFAULT 0,
    "userName" TEXT NOT NULL DEFAULT '',
    "rating" INTEGER NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "at" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "AssetRating_pack_weaponId_idx" ON "AssetRating"("pack", "weaponId");
