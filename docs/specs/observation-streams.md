# Live observation streams

A live request takes a snapshot of available input at a step boundary. New
observations continue to arrive during generation and are eligible for the next
step. The executor can use later observations to reject an outdated action.
An in-flight chat request keeps its original input.

## Screenshots

The existing companion capture, exclusion checks, JPEG scaling and SHM path
remain in place. The host records admitted observations before returning from
pixel deduplication. A repeat can advance the companion sequence and native
capture clock while retaining the same image sequence. `waitFresh` accepts
that observation. `waitChangedAfter` additionally requires a different image
sequence. Both support cancellation.

If typing has an uncertain outcome, a newer capture of the same target can
go to Slow for review even when the pixels are identical. This never releases
a queued Enter or permits retyping the same text in that run.

When the host has to draw a landing marker locally, it can sample the
64 × 36 luma grid from the painted pixels before JPEG compression. The
ingest path still checks dimensions and downsizes oversized images. Native
grids keep precedence, and a rewritten JPEG drops the SHM handle to the
original pixels. The click-safety patch check still uses the actual JPEG.

The observation store retains up to 16 recent frame references under a 12 MiB
budget, always retaining the newest frame. The host discards incompatible
history on a change of target, geometry, display, generation or exclusion
epoch. A normal single-frame step can advance to a newer compatible frame
before constructing its prompt and action basis. Motion sequences, crops and
already committed voice attachments keep their own provenance.

The fast step and the arbiter each check the admitted frame after any bounded
vision join. They take the newest compatible frame once, even if it lacks an
embedding. The prompt, JPEG, action basis and AX hint all use that frozen
selection. The HTTP transport never waits for a second image. A scope reset
during a join invalidates the pending selection.

A newer unmarked capture can supersede a one-shot landing marker. Keep the
point in its original coordinate space through the next completion check,
and only tell the model to inspect a crosshair when it matches the displayed
frame. Coordinates alone do not establish that the action succeeded. The
original image and its embedding key stay intact.

## Time and action evidence

The companion's monotonic clock orders captures, AX scan intervals and OS
input completion. The host's monotonic clock measures queue spacing, cache
age, encode attempts, ready receipts, model requests and executor dispatch.
Never subtract timestamps from different clocks. A legacy peer can use host
wall time for display freshness. Wall time alone cannot establish an action
delta. A motion trajectory uses native time for every interval and midpoint
when available, otherwise host timestamps for the entire trajectory.

The store keeps the latest model input and GUI action as small snapshots.
Their local IDs associate a decision with its subsequent dispatch and
receipt. A capture sequence identifies an observation, while the image
sequence identifies its pixels. AX retains scan identity and fixed labels.
A vision receipt belongs to the admitted source and encode attempt. Late
receipts cannot rewrite an earlier model snapshot or cross a scope reset.

| Query | Evidence |
| --- | --- |
| `latest()`, `atOrBeforeCapture(ms)` | Newest admitted capture, or last capture at or before a native timestamp |
| `lastModelObservation()`, `diffSinceLastObservation()` | Input selected for Fast or review, and changes since then, including during generation |
| `beforeAction(id)` | Latest compatible observation when the loop called the executor |
| `afterAction(id, selected)` | Fresh selected capture after a successful action, ordered by native time or a settled sequence |
| `actionHint(selected)` | Bounded difference from the dispatch observation to the exact image used for the next decision |

When both native time and a settled frame are available, both must agree.
A late pre-action frame cannot verify a click. Consecutive actions without
an intervening verified observation have no independent baseline. Failed
or preempted actions, expired evidence, evicted frames, task boundaries
and scope changes suppress the corresponding hint. Hints use a 1.5 s age
limit for the selected capture and action receipt. This limit adds no wait.

Fast and review compare already cached luma grids with both pointer markers
masked. Only complete, ordered AX scans on the same identified target can
add or remove state labels. Missing AX or grids omit the affected part of
the comparison. Neither a changed screen nor an unchanged one confirms
success. Hints cannot authorize a control binding or retry an action.

## Accessibility on macOS

Peers negotiate `ax_revision_v1`. The latest approved capture anchors the
target and window permissions. Observer events can invalidate and refresh a
foreground tree while the image stays unchanged. Value events coalesce over
40 ms. While the task or microphone is active, a missed-notification check
becomes due after 2 s with full subscription coverage or 500 ms otherwise.
Scans run serially, with one pending wakeup. An event during a scan invalidates
its result.

| Message          | Effect                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| `ax.invalidated` | Retire the prior generation and its control binding.                                                  |
| `ax.elements`    | Publish a sanitized table, scan ID, semantic revision, generation and native monotonic interval.      |
| `ax.verified`    | Refresh hints for the same verified table and revision. The original handles keep their frame number. |
| `ax.unchanged`   | Preserve the existing scroll-only geometry proof.                                                     |

Legacy peers retain frame-based AX delivery. Ordinary Fast steps wait zero
milliseconds for AX. Hints contain only fixed state labels from a recent,
complete table. A changed image can use hints if the same identified target
was scanned across its capture time and the scan took at most 250 ms. Click
and typing bindings retain the existing stricter checks. A step freezes the
original table for target comparison even if another scan arrives for the
same screenshot. A click bound to an exact AX element skips the on-demand
coordinate preflight capture, which would retire its own table. A frame or
table change before dispatch still invalidates the binding.

## Vision pre-encoding

The host offers frames during active tasks, speculative and watch runs,
eligible speech windows and the existing post-task warmup. Private HTTP
OpenAI-chat readers need explicit or detected frame deduplication support.
The client keeps one running encode, one recent priority candidate and the
latest ordinary candidate. During a short burst it can start an ordinary
encode every 100 ms. After 750 ms of continuous changes, it samples a fresh
arrival at least 450 ms after the previous start, or flushes the latest
candidate after 180 ms of quiet. A transition to low motion (less than 0.5%
grid change) restores fast sampling for one frame. Action verification and
eligible speech take priority without interrupting a running encode. During
a streaming wait, the host offers each candidate once. The loop reserves
the legacy active-settle path for readers without streaming observations.

The first eligible offer can start or share the reader's `/health` probe.
While discovery is pending, the queue keeps the same two candidate slots
and waits for confirmed support before checking load or uploading images.
Clearing the queue or switching readers discards the pending candidates.

A preflight target check still enters the observation store and the normal
action safety checks. Its request ID starts with `preflight-`. The host skips
speculative uploads for these checks and duplicate ordinary captures, while
explicit verification frames and landing markers still take priority. Before
a queued encode starts, the client also checks the foreground transport's
session-specific confirmed blob cache. Skipping an upload never creates a
vision-ready receipt.

After a successful GUI action without a native settled frame, a capable reader
can start one pixel-free load check in parallel with capture. The next action
frame can use the check once within 125 ms of its start, including the first
ordinary update after keyboard input. A new call, invalidation, reader change
or session mismatch prevents reusing that check. A negative response still
blocks the upload. This adds no sleep to capture, verification or inference.

Busy and failed attempts back off from 700 ms to 2.8 s. When foreground
inference ends, the client can recheck the latest candidate for that session
immediately after a busy load probe. The post-task warmup also offers the
latest admitted frame. Both paths still check load and respect HTTP rate
limits and error backoff. A successful encode resets the backoff. There is
no periodic upload of a stationary desktop.

The existing reader owns embeddings. The host accepts a streaming pre-encode
receipt only for `ready` and the exact image ID. A foreground request can
join a running upload of the same bytes and session for up to 12 ms. It
otherwise proceeds through normal image transport. The existing session
blob cache, inline or SHM fallback and HTTP 409 recovery still apply.

The full-duplex runtime snapshot exposes `observations` counters for captures,
AX publications, verification, invalidation, hints, vision offers, busy
responses, ready receipts, rejections and joins. A ready receipt confirms
pre-encoding at that point in time. Only reader-side metrics can establish
a subsequent GPU cache hit.
