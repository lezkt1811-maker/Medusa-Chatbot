-- The whole of what the tap counter keeps (database medusa-taps).
CREATE TABLE IF NOT EXISTS taps (day TEXT, link TEXT, spot TEXT, n INTEGER NOT NULL, PRIMARY KEY (day, link, spot)) WITHOUT ROWID;
