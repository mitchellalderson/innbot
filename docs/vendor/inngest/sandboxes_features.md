# Sandboxes features

> Run code in an isolated microVM and follow Sandbox operations in the same trace as your durable function.

Use a Sandbox when generated code needs its own Linux environment. Inngest records Sandbox operations with your durable function steps, so you can inspect and retry the surrounding work. Pause and resume continue the same Sandbox; snapshot and clone start a new one from saved state.

## Explore the features

- [Base images](/docs-markdown/sandboxes/features/base-images) — Choose the environment your sandbox work starts in, including your own published image.
- [Custom images](/docs-markdown/sandboxes/features/custom-images) — Build with Docker, upload the saved image, and launch a Sandbox with your code and dependencies.
- [Pause and resume](/docs-markdown/sandboxes/features/pause-and-resume) — Pause sandbox work and continue it later.
- [Snapshots and restore](/docs-markdown/sandboxes/features/snapshots-and-restore) — Capture a Sandbox state and clone a new one from it.
- [Cloning](/docs-markdown/sandboxes/features/cloning) — Create another sandbox from an existing state.
- [Durable filesystems](/docs-markdown/sandboxes/features/durable-filesystems) — Keep a sandbox's files through pause, snapshot, restore, and clone. Use S3-backed persistent mounts to share filesystems across sandboxes.
- [SSH](/docs-markdown/sandboxes/features/ssh) — Access a sandbox for interactive work. SSH is planned for the initial launch.
- [Secrets](/docs-markdown/sandboxes/features/secrets) — Select existing workspace secrets when creating a fresh sandbox. Secrets are supported in the beta.
- [Managed lifecycle](/docs-markdown/sandboxes/features/managed-lifecycle) — Let the durable run coordinate sandbox start, stop, and retries.
- [Commands](/docs-markdown/sandboxes/features/commands): Run commands with `$` as durable steps, and read their output and failures.
- [Tools](/docs-markdown/sandboxes/features/tools): Let code in a Sandbox call functions in your app as durable steps.
- [Isolation and security](/docs-markdown/sandboxes/features/isolation-and-security) — Understand the microVM isolation boundary.
- [Traces](/docs-markdown/sandboxes/features/traces) — See sandbox activity alongside the rest of a durable run.

For deployment previews, see [branch deploys](/docs-markdown/platform-and-operations/environments-and-branch-deploys).