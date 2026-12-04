PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE "pets" ("id" INTEGER PRIMARY KEY, "name" TEXT, "path" TEXT);
INSERT INTO pets VALUES(1,'Rex','C:\dir\');
INSERT INTO pets VALUES(2,'Mia''s cat',NULL);
COMMIT;
