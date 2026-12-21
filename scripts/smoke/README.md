# Smoke test

One short end-to-end check of the real stack, outside `pnpm test`:

```bash
pnpm smoke
```

It takes about 20 seconds and needs no model key and no network:

- It starts the Inngest Dev Server and the innbot server on free ports, with a scratch `DATA_DIR` that is deleted afterwards. The Dev Server comes from `INNGEST_CLI=/path/to/inngest`, or else an `inngest-cli` (1.58.0 or later) that `npx` has already cached; failing both, it is fetched with `npx`.
- It points the app at `mock-model.mjs`, a small local OpenAI-compatible server with canned replies.
- It checks seven things:
  1. A message gets a stored answer.
  2. A tool call (`memory_search`) runs and is recorded.
  3. A hand-off to a teammate (`delegate`) reports back.
  4. A message sent while a run is going reaches the model, and both runs finish.
  5. A routine's "run now" completes.
  6. A run whose model call fails is marked failed and leaves a "Failed:" note.
  7. Stop ends a run while its model call is still in flight. The run stays stopped and posts nothing.

Environment variables:

- `SMOKE_VERBOSE=1` prints the server's and the mock's logs, plus run status changes.
- `SMOKE_KEEP=1` leaves everything running after a failure, so you can inspect it. Ctrl-C to stop.
