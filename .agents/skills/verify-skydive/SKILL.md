---
name: verify-skydive
description: Run the Skydive pstack gate for live control, voice, native or benchmark changes, performance claims and size reductions. Check user-visible effects and evidence before accepting a change.
---

# Verify Skydive

Read [the shared verification skill](../../../.cursor/skills/verify-skydive/SKILL.md) first. Use its [feature map](../../../.cursor/skills/verify-skydive/features/README.md) to choose the applicable journeys. Run from the repository root. The headless check never authorizes a foreground session. Local output never certifies a release. Only the protected [certification job](../../../.github/workflows/skydive-certify.yml) publishes the accepted output.
