// Run: node --test lib/brief.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gameLine, gameStatus, splitReview } from './brief.mjs'
import { memDb } from './testdb.mjs'

test('review: aged items first, oldest first, nothing dropped', () => {
    const now = Date.parse('2026-12-21T00:00:00Z'), it = (key, d) => ({ key, updatedAt: new Date(now - d * 86_400_000).toISOString() })
    const items = [it('new', 1), it('old', 9), it('older', 30)]
    const r = splitReview(items, 7, now)
    assert.deepEqual(r.aged.map((x) => [x.key, x.days]), [['older', 30], ['old', 9]]); assert.deepEqual(r.fresh.map((x) => x.key), ['new'])
    assert.equal(splitReview(items, 0, now).fresh.length, 3)
})
test('games: one line per game from items, releases, playtests and crashes', () => {
    const db = memDb()
    db.exec(`CREATE TABLE IF NOT EXISTS Project (id INTEGER PRIMARY KEY, slug TEXT, name TEXT, type TEXT, archived INTEGER DEFAULT 0, sort INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS ItemProject (id INTEGER PRIMARY KEY, itemId INTEGER, projectId INTEGER);
CREATE TABLE IF NOT EXISTS PerfGame (id INTEGER PRIMARY KEY, slug TEXT, name TEXT, repo TEXT);
CREATE TABLE IF NOT EXISTS "Release" (id INTEGER PRIMARY KEY, repo TEXT, version TEXT, ci TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS Playtest (id INTEGER PRIMARY KEY, game TEXT, tags TEXT, text TEXT, at TEXT);
INSERT INTO Project (id, slug, name, type, archived) VALUES (1,'game-x','Game X','game',0),(2,'game-y','Game Y','game',0),(3,'web','Web','web',0),(4,'game-z','Z','game',1);
INSERT INTO PerfGame (slug, name, repo) VALUES ('gx','Game X','x');
INSERT INTO Item (id, key, title, kind, status) VALUES (1,'a','a','issue','queue'),(2,'b','b','task','blocked'),(3,'c','c','task','done');
INSERT INTO ItemProject (itemId, projectId) VALUES (1,1),(2,1),(3,1);
INSERT INTO "Release" (repo, version, ci, at) VALUES ('game-x','v0.1.0','passing','2026-12-01'),('game-x','v0.2.0','failing','2026-12-02');
INSERT INTO Playtest (game, tags, text, at) VALUES ('gx','bot,fail','map=m result=fail crashes=1','2026-12-03');`)
    const g = gameStatus(db)
    assert.deepEqual(g.map((x) => x.slug), ['game-x', 'game-y'])
    assert.equal(gameLine(g[0]), '- Game X: 2 open (1 issues, 1 blocked); v0.2.0 2026-12-02 CI failing; playtest fail 2026-12-03; 0 open crash groups')
    assert.equal(gameLine(g[1]), '- Game Y: 0 open (0 issues, 0 blocked); no release; no playtest; 0 open crash groups')
})
