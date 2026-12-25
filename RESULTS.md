# Test results

What happened when this server ran on a live Catalyst project, with made-up notes.
I work on Catalyst at Zoho. The tests were run with Claude Code.

## Setup

| | |
|---|---|
| Test date | 25 December 2026, about 10:35 to 10:45 IST |
| Catalyst environment | Development, India data centre |
| App | AppSail, stack `node24`, 512 MB |
| Tools | `zcatalyst-cli` 1.27.2, Node.js 24.24.0 |
| SDK | `@zcatalyst/auth` 1.0.1, `@zcatalyst/datastore` 1.0.0 |
| MCP | `@modelcontextprotocol/server` 2.6.0, `@modelcontextprotocol/client` 2.6.0, Inspector 2.20.0 |

This was one short session, so treat it as what happened, not a guarantee.

Two things differ from the README:

- **An existing AppSail app of the test project was reused,** because the project already had five. Only the name in `catalyst.json` was changed. Creating a new app was not measured.
- **The table was created through the Catalyst API,** with the columns from the README, not by hand in the console. Removing the App User permissions through the API was refused as unreadable input, so that step was not tested.

## Deploy

```bash
npm run setup
npm test
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
npm run new-space -- home
npm run new-space -- work
catalyst deploy --only appsail:agent-memory
```

```
ℹ tests 32
ℹ pass 32
ℹ fail 0

✔ Catalyst deploy complete!
```

The first deploy took 19 seconds. `catalyst init` kept the existing `catalyst.json`. The first answer after a deploy took 1.1 seconds, and saving a note took 94 to 145 ms from a computer in India.

## Clients that were connected

| Client | Protocol | Result |
|---|---|---|
| Official MCP client, default settings | 2025-11-25 | Connected. All five tools worked. |
| Official MCP client, `versionNegotiation: { mode: 'auto' }` | 2026-07-28 | Connected. All five tools worked. A long-lived subscription was refused with "Subscription limit reached". |
| MCP Inspector, `--cli --transport http` | Not recorded | Listed the five tools and called each one. |
| `curl`, with the commands from the README | None | 401 without a token, then a saved note, then the same note from the search. |

Claude Code, Codex and Cursor were **not** connected. Their configuration examples were compared with the public docs only.

The answer to a call was a complete `text/event-stream` that ended by itself. No session header was sent.

```
event: message
data: {"result":{"content":[{"type":"text","text":"{\"saved\":{\"id\":\"NOTE_ID\",\"revision\":1}}"}]},"jsonrpc":"2.0","id":1}
```

## Access

| Request to `/mcp` | Result |
|---|---|
| No token, a wrong token, `Basic`, the token without `Bearer`, or the hash instead of the token | 401 with `WWW-Authenticate: Bearer` |
| MCP client with no token or a wrong one | Refused while connecting |
| MCP Inspector with no token or a wrong one | Stopped with `auth_required` |
| `Origin` not on the list, and on the list | 403, and 200 |
| GET, PUT and DELETE | 405 with `Allow: POST` |
| `/app-config.json` | 404 |

## Two spaces

Two clients, `home` and `work`, each saved a note and then tried to reach the other's. 46 checks, all as expected:

- Search by word, by tag, by the other note's ID, and with quotes, wildcards and ZCQL: nothing from the other space.
- `list_notes`, with and without the other space's tag: only its own notes.
- `update_note` with the right ID and revisions 1 to 3, and `forget_note`: the same answer as for an ID that doesn't exist.
- An extra `space` input: ignored.
- Both notes were unchanged at the end.

## One note edited by many at the same moment

| Test | Winners per round | The others |
|---|---|---|
| 20 `update_note` calls over HTTPS, 5 rounds | 1, 1, 1, 1, 1 | 19 conflicts, each with the winner's text |
| 60 calls over HTTPS, 4 rounds | 1, 1, 1, 1 | 59 conflicts, each with the winner's text |
| 20 updates inside one instance, held until all had read revision 1, 6 rounds | 1, 1, 1, 1, 1, 1 | 19 conflicts, each with the winner's text. One row for revision 2. |

No call got a 429 in these rounds, so asking a busy Data Store again was only tested locally.
The third test used a temporary route that isn't in this repo.

## Forgetting

| Test | Result |
|---|---|
| Forget while 8 updates of the same note arrive over HTTPS, 8 rounds | Forgotten every time |
| An insert held back and let go 0 to 300 ms after the marker or the first delete, 12 rounds | The edit got "No note with id", and only the marker was left |
| The clean-up UPDATE held back in the same way, 12 rounds | Only the marker was left |

After each round over HTTPS, `search_notes`, `list_notes` and `update_note` found nothing. After all rounds, these queries went straight to the table:

```sql
SELECT rev_key, listed_in, rev, note_text, note_tags FROM MemoryNotes WHERE rev < 1000000 LIMIT 300
SELECT COUNT(ROWID) FROM MemoryNotes WHERE rev = 1000000 AND note_text IS NULL
```

The first returned only the one note that hadn't been forgotten yet, and no rows after that one was forgotten too. The second counted 84 markers, all without text.

## Search and ZCQL

| Test | Result |
|---|---|
| `cafe`, `CAFÉ`, `café` | Each found "Café opens at nine" and "CAFE closes at ten" |
| `हिन्दी`, `東京`, `会議` | Found |
| `straße`, `strasse` | Found "Straße", and found nothing |
| `İstanbul`, and accents stored as separate characters | Missed some notes at first. Fixed in this version, deployed again, and found. |
| `*`, `%`, `?`, `'` | "Search needs at least one word or number." |
| A note with `'`, `"`, `*`, `%`, `\`, ZCQL, a line break and emoji | Came back unchanged, and was found by its own text |
| Tag `food` with another note tagged `food-old` | Only the note tagged `food` |
| 7 notes in pages of 2 | Each note once |
| `ORDER BY rev DESC` with 12 revisions | 12, 11, 10, 9 and so on: sorted as numbers |
| `rev_key IN (...)` with 40 keys | The 8 rows that existed |
| Marker row | First in `ORDER BY rev DESC`, with `note_text` null |

## Size limits

All of these were sent in several chunks, without `Content-Length`.

| Body | Result |
|---|---|
| Text of 2,000 characters | Saved |
| Text of 2,001 and of 60,000 characters | Refused by the input check |
| 70 kB and 2 MB | 413 `Request is too large` |
| 200 kB as `text/plain` or another type | 415 |
| Not JSON, or empty | 400 |

A note of 2,000 characters in Chinese and emoji with 8 tags of 24 characters came back unchanged.

## Logs

The application log of the session and the last 100 lines of the access log were searched for both tokens, the word `Bearer` and words from the notes. None of them appeared.

Data Store errors were forced with a wrong table name. Every tool answered "The memory is not available right now", and a log line looked like this:

```
list_notes failed: {"statusCode":400,"code":"ZCQL QUERY ERROR","message":"No such Table with the given name exists."}
```

## Only tested locally

- A connection that breaks after an insert, a busy Data Store, and a forget that fails halfway
- The limits of 100 revisions and 2,000 notes

## Not tested

- Claude Code, Codex and Cursor as clients, and MCP clients in a browser
- Creating a new AppSail app, creating the table in the console, and removing the App User permissions
- Speed with many notes, the Production environment, and other data centres
