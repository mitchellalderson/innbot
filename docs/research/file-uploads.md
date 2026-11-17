# File uploads in chat: recommended approach

Research note, 2026-11-17. Not built yet.

## Decision

- **Bytes** live in a `FileStore` blob abstraction: local disk in dev (`.data/files/<sha256>`), S3-compatible (R2, S3, MinIO) when deployed. Metadata lives in Postgres (`files` table). Bytes never go in the DB, thread history or Inngest events: those carry file ids only. Threads are capped at about 4MB.
- **How the agent reads a file**, by type:
  - **Images:** native image parts, expanded by the model adapter at call time from a marker in the message.
  - **Everything else, PDFs included:** text is extracted on the server when the file is uploaded. Agents read it through tools: `file_info` (structured, doesn't taint), `file_read({ fileId, from, to })` and `file_search` (both taint). Large files never sit in context.
  - **Small, visual PDFs:** native PDF parts (phase 2).
  - **CSV/XLSX that needs computation:** staged into the thread's Inngest sandbox for Python (phase 3, cloud only, hidden when sandboxes aren't available).
- **Trust:** uploads are untrusted by default (prompt injection in documents). Taint applies when file content reaches the model, not at upload. Files an agent fetches are always untrusted.

## Limits

- 25 MB per file; 10 files and 50 MB per message.
- Images are downscaled to 1568px on the long edge, 5 MB at most.
- A PDF goes native only at 100 pages or fewer and 10 MB or less.

## Contract (additive)

- `FileRef { id, name, mime, size, kind, status, pages, origin, trusted }`, where kind is `image | pdf | document | sheet | text | other`.
- A `file` variant on `PostAttachment`.
- `SendMessageBody.fileIds`.
- Routes: `POST /files` (multipart), `GET /files/:id`, `/files/:id/content`, `/files/:id/text`.
- `MessageEventData.files` (refs only).
- `EV.fileUploaded`, which triggers an extraction function. Extraction libraries: `unpdf`, `mammoth`, `exceljs`, `papaparse`.

## UX

- **Attaching:** drag (with a "Drop to attach" overlay), paste images, or the paperclip button.
- **Before sending:** chips above the input show upload progress (XHR) and errors stated plainly ("Too large. 25 MB max."). Send waits for uploads to finish.
- **After sending:** messages show file chips. A click opens a preview in the right column with Download.

## Plan

1. **Server (3–4 days):** FileStore, the `files` table, the upload route with MIME sniffing, extraction, the file tools, the manifest in `formatMessage`, image expansion in the adapter, taint.
2. **Web (2 days):** composer attach, drop and paste; message chips; preview.
3. **Phase 2 (1 day):** native small PDFs. **Phase 3 (2 days):** sandbox staging for spreadsheets.
4. **Tests (fast, critical path):**
   - FileStore round trip.
   - Upload limits and MIME check.
   - Extraction on tiny fixtures.
   - The `file_read` range and its taint flag.
   - No bytes in events or history.
   - One chip-state test.

## Open question

Spec §5.7 says commands get no network unless asked each time. Staging big files into a sandbox means either chunked `files.write`, where the bytes land in step state, or allowing network only in a host-run setup step.

## Sources

- https://openrouter.ai/docs/features/multimodal/pdfs
- https://openrouter.ai/docs/guides/overview/multimodal/image-understanding
- https://platform.claude.com/docs/en/build-with-claude/pdf-support
- https://platform.claude.com/docs/en/build-with-claude/files
- Vendored Inngest docs: `labs_agents_reference-sandboxes.md`, `sandboxes_limits.md`, `labs_agents_reference.md`
