-- Map conversion mappings: panel rows the converter reads (map_mapping) and what each converted map used.
CREATE TABLE IF NOT EXISTS "map_mapping" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "scope" TEXT NOT NULL DEFAULT 'global',
    "game" TEXT NOT NULL DEFAULT '',
    "map" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL,
    "original" TEXT NOT NULL,
    "matching" TEXT NOT NULL DEFAULT 'exact',
    "replacement" TEXT NOT NULL DEFAULT '',
    "data" TEXT NOT NULL DEFAULT '{}',
    "source" TEXT NOT NULL DEFAULT '',
    "url" TEXT NOT NULL DEFAULT '',
    "author" TEXT NOT NULL DEFAULT '',
    "licence" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "enabled" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TEXT NOT NULL DEFAULT '',
    "updatedAt" TEXT NOT NULL DEFAULT '',
    "updatedBy" TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS "MapMappingUse" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "pack" TEXT NOT NULL,
    "mapId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "original" TEXT NOT NULL,
    "replacement" TEXT NOT NULL DEFAULT '',
    "rule" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL DEFAULT '',
    "url" TEXT NOT NULL DEFAULT '',
    "author" TEXT NOT NULL DEFAULT '',
    "licence" TEXT NOT NULL DEFAULT '',
    "unmapped" INTEGER NOT NULL DEFAULT 0,
    "count" INTEGER NOT NULL DEFAULT 0,
    "data" TEXT NOT NULL DEFAULT '{}',
    "reportedAt" TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS "map_mapping_scope_game_map_kind_original_key" ON "map_mapping"("scope", "game", "map", "kind", "original");
CREATE UNIQUE INDEX IF NOT EXISTS "MapMappingUse_pack_mapId_kind_original_replacement_key" ON "MapMappingUse"("pack", "mapId", "kind", "original", "replacement");
CREATE INDEX IF NOT EXISTS "MapMappingUse_kind_original_idx" ON "MapMappingUse"("kind", "original");
