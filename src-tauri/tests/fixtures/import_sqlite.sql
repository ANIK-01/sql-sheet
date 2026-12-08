BEGIN TRANSACTION;
CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
INSERT INTO "authors" VALUES(1,'O''Brien');
INSERT INTO "authors" VALUES(2,'Ana \ Souza');
CREATE TABLE books (id INTEGER PRIMARY KEY, author_id INTEGER NOT NULL REFERENCES authors(id), title TEXT, price REAL);
INSERT INTO "books" VALUES(1,1,'It''s; a "test"',9.99);
INSERT INTO "books" VALUES(2,2,'Second',NULL);
CREATE TRIGGER books_ai AFTER INSERT ON books BEGIN UPDATE authors SET name = name WHERE id = NEW.author_id; END;
COMMIT;
