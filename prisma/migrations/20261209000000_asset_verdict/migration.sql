-- The visual judge's verdict on an asset (good | wrong | unverified; '' for kinds the judge does not look at). ensureColumns adds it too.
ALTER TABLE "AssetWeapon" ADD COLUMN "verdict" TEXT NOT NULL DEFAULT '';
