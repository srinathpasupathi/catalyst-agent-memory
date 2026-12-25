# Prompt

Open this repo in your coding agent and paste this:

```text
Set up and deploy this memory server to my own Catalyst by Zoho project.

Read README.md and AGENTS.md first and follow them. Then:

1. Check that I have Node.js 22 or later and the Catalyst CLI, and that I'm logged in. If I'm not, ask me to run `catalyst login` myself.
2. Ask me for my Catalyst org ID and project ID, and for the names of the spaces I want. Don't guess them or pick a project for me.
3. Tell me exactly how to create the MemoryNotes table in the console, with every column, type and setting from the README, and how to remove the App User permissions. Wait until I say it's done.
4. Link the folder with `catalyst init` as in the README and keep the existing catalyst.json.
5. Run `npm run setup` and `npm test`. Stop if anything fails.
6. Ask me to run `npm run new-space -- NAME` myself for each space, keep the tokens, and put the name=hash entries into appsail/app-config.json. I should not paste a token into this chat. Check that git ignores the file.
7. Show me the project you will deploy to and wait for my yes. Then run `catalyst deploy --only appsail:agent-memory`.
8. Give me the commands under "Check it works" to run with my token, and look at the results with me.
9. Show me how to connect my client, with the token in an environment variable.

Tell me in your own words why saved notes are untrusted, and what I should never store.
Don't weaken the token check or the space check to get past an error. If something in the README turns out to be wrong, tell me.
```
