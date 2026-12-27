# Local voice intent evaluation

Build the workspace with `pnpm build`. The standalone and serve CLIs opt in with
`SKYDIVE_JEV_BASE_URL` pointing at a trusted HTTP loopback PolyStrata API root
(e.g. `http://127.0.0.1:18525/v1`). Set `SKYDIVE_JEV_MODEL` and
`SKYDIVE_JEV_API_KEY` for that service if needed. Do not reuse chat credentials.
For a forwarded endpoint, the provider at the other end of the tunnel receives
transcript text and short task context. Use a trusted backend with calibrated
Decision Mode, stable scoring and prefix snapshots enabled. The host does not
start or reconfigure the model server.

By default the host prewarms three stable prefixes for intent, scheduling and requests
after interruption. Every eligible final gets a six-way
semantic score. A new goal during a task or a steer with no active target
can require a separate scheduling score (run now, wait for success, or
clarify). Both requests share one 450 ms deadline. Failure of the second
stage leaves the utterance unexecuted. Only one dependent follow-up is held, in
memory, until the same task succeeds. Stop, replacement, privacy suppression
or a failed prerequisite prevents dispatch. A fresh request after an unsuccessful
turn gets a scheduling score with `task_ended` set. Only a NOW decision can start
the new turn. It never resumes the previous action. The controller keeps local emergency stop and echo/privacy
guards. It defers speculative partial actions until classification when enabled.
Missing configuration keeps the synchronous rules. First-stage timeout, HTTP or
protocol failure falls back to the original triage for the same utterance if
the session and task still match. Aborted or superseded decisions are ignored.
A progress query only reads current task evidence or a task that ended within
30 seconds. It only replies for a named button with a confirmed click outcome.
Task state, queue and clarification decisions do not generate replies.
A progress query never authorizes a pending action. No explicit confirmation
comes from a model score.

Set `SKYDIVE_JEV_ROUTING=joint` together with the loopback configuration to
use a single classifier request. The host and `run.mjs` share this option.
The six intents are unchanged. JEV scores one choice combining intent with
the applicable scheduling decision. It supplies one calibrated score per
pair. Idle, ongoing, completed and interrupted tasks have separate fixed
prefixes. Only task lifecycle selects the prefix. All state values and the
transcript stay after the stable boundary. A new final arriving during a
Slow request holds its verdict until the initial intent decision settles
within the existing deadline. A correction or supplement invalidates the
old verdict without restarting the task or resetting its budget. Progress
queries and ignored input leave the verdict intact.

## Running

Run from the repository root. Never pipe the server credential to a log.
The tests use text or generated fixtures, no desktop automation or microphone.

```sh
HOLDOUT=1 FOLLOW_UPS=1 INTERRUPTED=1 node benchmarks/voice-intent/run.mjs > decisions.jsonl
FOLLOW_UPS=1 REPS=2 node benchmarks/voice-intent/host-replay.mjs > followups.jsonl
INTERRUPTED=1 node benchmarks/voice-intent/host-replay.mjs > interrupted.jsonl
REPS=3 node benchmarks/voice-intent/host-replay.mjs > host.jsonl
PAIRS=24 node benchmarks/voice-intent/contention.mjs > shared.jsonl
node benchmarks/voice-intent/summarize.mjs decisions.jsonl host.jsonl shared.jsonl followups.jsonl interrupted.jsonl
```

- `run.mjs` pairs cached and uncached scores with identical stable boundaries
  and alternating order. The model is scored even on emergency stops. The
  route column simulates the host stop override and timeout using elapsed
  time. The effective column includes scheduling, and ms includes both calls.
  With FOLLOW_UPS=1, 40 additional cases score semantics and policy separately.
  INTERRUPTED=1 adds 18 cases after a cancelled, paused, or failed task.
  The scoring deadline is 5 s so slow calls can still be measured.
  Actual host timing and side effects are measured separately in `host-replay.mjs`.
- Provide a directory as the first argument to `run.mjs` to include historical
  data. It must contain the Decision Mode `main/samples.json` as `legacy.json`,
  the 47-entry `live-voice-cases.json` as `replay.json`, and the ten-text
  array from #26's in-flight replay as `route.json`. These local fixtures
  are excluded from source control. Set `SKIP_LEGACY=1` to omit the separate
  original three-task replay. Set `CACHE_ONLY=1` for just the cached arm.
- `host-replay.mjs` holds a foreground task open with a scripted Fast stream.
  A synthetic companion presents an AX Play button and returns a cancelled
  click. It exercises the real host through in-memory transport. Setting
  `REPLAY_SCORES` substitutes a saved decisions file for the network and
  cannot measure model latency. `BASELINE_ONLY=1` runs the original rules.
- With `FOLLOW_UPS=1`, host replay uses three browser/search phrasings both
  during and after the first task. It checks task order, goal text, no fallback
  and exactly one simulated type/press sequence. Requires the real classifier.
  Fast and Slow are scripted, so this does not prove a web page was loaded.
- With `INTERRUPTED=1`, host replay sends a pointer takeover during the
  first turn. It checks the cancellation, outcome of the next final and
  absence of any automatically repeated action. A second turn uses a
  scripted completion to isolate the routing decision.
- `contention.mjs` issues four-token streaming chat requests using production
  Fast and Slow text templates, varying timestamps and interleaving which
  arm goes first. This is a shared-instance contention probe. It excludes
  vision, screen pre-encoding and complete task runtime.
- `summarize.mjs` reports nearest-rank P50 and P95, in that order. Keep
  warm-ups, model accuracy, simulated routing and physical effects separate.

## Scoring

The 54 development cases include a synthetic Play button example. The 38 extra cases are kept in
a separate file. The 74 ambient cases use the repo's Chinese and English
prompts with unrelated audio scored as IGNORE under the proposed semantics.
Original labels are retained in the raw rows. Neither system has speaker ID.

Score the original 120 Decision Mode cases under their own labels. In a
separate comparison, group independent operations in 36 intent items under
NEW, and compare 36 revisions by whether they invalidate the old action
(STOP, CORRECT, NEW) or keep it. The 48 ASR cut items only belong to the
legacy comparison. Evaluate the 47 cumulative-ASR fixtures at their final
transcript only, with replacement goals, withdrawn actions and dictation
relabeled for the new semantics. The #26 replay uses an unrelated meeting
task as a concrete busy context. Eight explicit requests should start a new
task. The other two should neither replace nor stop the task. Do not pool
these metrics as a single classification accuracy.
