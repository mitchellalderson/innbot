# Sandboxes overview

> Run generated code or test a project in an isolated microVM while your durable function coordinates the job.

Run generated code or test a project in a fully isolated microVM while your durable function coordinates the job. Sandboxes boot in under a second. You can pause and resume the same Sandbox, or snapshot it and clone a new one. Inngest coordinates their lifecycle with the run and shows sandbox activity in the same trace. You can give code its own execution environment without building a separate service to start, stop, and track it.

## Why use a Sandbox?

For example, an agent can edit a repository and run its tests in a Sandbox. The durable function coordinates the task while the generated code runs in a separate microVM.

A durable run can include steps, waits, and retries that span more than one request or process. Sandbox operations belong in that run. Inngest can coordinate the environment as the work advances and record what happened alongside the rest of the execution. This lets you inspect the code execution and the workflow that led to it in one place.

## What you can do

- **Boot quickly.** Start a microVM in under a second when work needs an isolated environment.
- **Run code in isolation.** Keep code that needs its own environment apart from the function's runtime.
- **Pause and continue.** Stop active work and continue when the job is ready.
- **Snapshot and clone.** Save Sandbox state and start a new Sandbox from it. Pause and resume continue the original Sandbox. Files persist through these operations.
- **Follow the work in a trace.** See sandbox activity with the steps and events of the durable run.
- **Run Python or TypeScript in one call.** Get a typed result back and nothing to clean up. [Managed lifecycle](/docs-markdown/sandboxes/features/managed-lifecycle#run-python-or-typescript-in-one-call)
- **Run commands like a script.** `sb.$` runs a command as one step and returns text, lines, or JSON. [Commands](/docs-markdown/sandboxes/features/commands)
- **Call your app from the Sandbox.** Sandboxed code calls your functions as durable steps that run with your credentials. [Tools](/docs-markdown/sandboxes/features/tools)
- **Start from your own image.** [Base images](/docs-markdown/sandboxes/features/base-images#choose-an-image)

The lifecycle depends on the API you use. With the low-level `step.sandbox.create()` API, your function calls create and destroy as durable operations and handles cleanup after permanent failure. `step.sandbox.python` and `step.sandbox.typescript` start a Sandbox, run your code, and destroy it in one call.

## How Sandboxes fit into Inngest

An Inngest function coordinates the job. It may call a Sandbox for isolated code execution, wait for another event, and continue later. The durable run provides the shared context for those actions. The trace connects the workflow and its Sandbox activity.

Sandboxes provide an execution environment for work inside a run. They are separate from where you host an Inngest app's functions. Inngest [branch deploys](/docs-markdown/platform-and-operations/environments-and-branch-deploys) are different: they give a Git branch its own deployment preview and event data.

## Next steps

- [Quick start](/docs-markdown/sandboxes/quick-start) — run your first Sandbox.
- [Features](/docs-markdown/sandboxes/features) — understand isolation, lifecycle controls, and traces.
- [Guides](/docs-markdown/sandboxes/guides) — use Sandboxes in durable work.
- [Limits](/docs-markdown/sandboxes/limits) and [Reference](/docs-markdown/sandboxes/reference) — check exact support, behavior, and API details.
- [Inngest CI](/docs-markdown/labs/ci) is an Inngest Labs project built on Sandboxes: write CI pipelines in TypeScript and run each job on its own Sandbox.