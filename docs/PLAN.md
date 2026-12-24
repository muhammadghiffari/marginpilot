# MarginPilot Final Implementation Plan

> The newer plan is `docs/PLAN-2.md`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Public demo with proof. **Spec:** `docs/PRD-final.md`

## Review Focus
- The public server restarts during a demo: the page recovers and shows a clean state. (Task 4)
- Two visitors at once: their demos do not mix. (Task 4)
- The model returns broken JSON or no answer: no action, clear message. (Task 3)

### Task 1: Fresh check and CI
- [ ] Clone into a new folder, run `scripts/verify-all.sh`, save the output in `docs/evidence/`. Explain any difference from 375
- [ ] Add `.github/workflows/verify.yml` with the same script
- [ ] Commit `ci: run the full check on pull requests`

### Task 2: Attack scenarios
- [ ] Find the existing refusal tests and reuse them. Add only what R4 still needs
- [ ] The demo shows each attack in three steps: what the attacker wrote, what the agent proposed, why the contract refused
- [ ] Commit `feat: three visible attacks`

### Task 3: One real model run
- [ ] A command that runs one session with a cost cap of 1 US dollar and saves everything except the key
- [ ] Tests with a fake client: broken answer, timeout, cap reached
- [ ] The key comes from `.env`, which the owner fills in. If it is missing, write the steps in `docs/HUMAN.md` and go on
- [ ] Commit `feat: recorded live-model run`

### Task 4: Public demo
- [ ] Simulation mode by default. No private key on the server
- [ ] One container with a health check, and a deploy file for the host the owner chooses. Write the steps in `docs/HUMAN.md`
- [ ] Check with the Chrome DevTools MCP at 390 px and 1440 px: no console errors, keyboard works
- [ ] Commit `feat: public simulation demo`

### Task 5: README and status
- [ ] First screen: one sentence, the demo link, "the lending market is simulated", and a picture of the flow
- [ ] A table of claims and proof. Remove claims without proof
- [ ] Update `STATUS.md`. Commit `docs: final README`
