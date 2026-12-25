# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

A stateless remote MCP server on Catalyst AppSail. It stores notes for agents in one Data Store table, one row per revision.

## Layout

- `appsail/index.js` starts the server on the AppSail port
- `appsail/app.js` HTTP, origin check, token to space, body limit
- `appsail/spaces.js` reads `MEMORY_SPACES` and compares token hashes
- `appsail/mcp-server.js` tool names, schemas, descriptions, warnings
- `appsail/memory.js` save, update, forget, limits. No Catalyst calls
- `appsail/store.js` the only file that uses the Catalyst SDK
- `scripts/new-space.js` makes a token and its hash
- `test/fake-catalyst.js` fake Data Store API that the real SDK talks to. It reads the table from README.md

## Commands

- `npm run setup` then `npm test`. Use Node 24.
- `catalyst deploy --only appsail:agent-memory` deploys. Ask the user first. It removes nothing from the table.

## Catalyst rules this code relies on

- Use `@zcatalyst/auth` and `@zcatalyst/datastore`, not `zcatalyst-sdk-node`, which is [deprecated](https://docs.catalyst.zoho.com/en/announcements/2026/js-sdk-launch/).
- Those packages need Node 22 or later. On Node 20, npm silently installs 0.0.x when no version is given. Keep exact 1.x versions and check the lockfile after any install.
- `await zcAuth.init(req, { scope: 'admin' })` reads headers that Catalyst adds to each request, so run it per request. Always give the scope.
- Always pass the app to the service class, so calls run with the scope you chose: `new Datastore(app)`.
- `executeZCQLQuery` returns rows wrapped by table name. Numbers in them are strings.
- ZCQL has no bound parameters. Every value must fit a pattern in `SAFE`. The `LIKE` wildcard is `*`.
- ZCQL takes five conditions in a WHERE by default. `find` uses all of them.
- `=` ignores upper and lower case, unique columns do not. So space names, tags and IDs are lower case only.
- `LIKE` sees a letter with a built-in accent and a letter followed by an accent as different text. `memory.js` turns both notes and searches into NFC.
- `LIMIT` starts at 1. One DELETE can leave rows behind, so repeat it until a SELECT finds none.
- A conditional UPDATE is not a lock. Use an insert into a unique column.
- The SDK resends writes after a dropped connection. A `DUPLICATE_VALUE` can be about your own row, so compare `write_token`.
- `INVALID_ID` can also mean that the table is missing.
- Listen on `X_ZOHO_CATALYST_LISTEN_PORT`. The AppSail stack for Node 24 is `node24`.
- AppSail uploads `appsail/` as it is. Its dependencies belong in `appsail/package.json`, not the root one.

## Don't change

- Every query that takes a note ID or a word also has the space in it. The one exception checks row keys of notes that were already found in the space.
- The space comes from the token. Never add it as a tool input.
- The order in `forget`: the marker first, then the deletes. And the second look in `update`, after the insert.
- The same answer for a missing note and a note in another space.
- `describeError`. Logging a whole SDK error can log request headers with tokens.
- The warnings in `mcp-server.js`. Notes are untrusted text.
- Never commit `appsail/app-config.json`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
