# TryKai

Marketplace for short in-person workshops in Singapore. React and Vite on Vercel, Supabase (Postgres, Edge Functions), Stripe Connect. Live since 1 December 2026 at trykai.sg, with real guests, hosts and payments.

## Finding context

The docs in `Markdowns/` are over 600 KB together. Search them for the feature, table or file you are touching and read those sections, not whole files.

- `HANDOVER.md`: current state and operational rules. Start with its status section.
- `ENGINEERING.md`: how things work. Section 4 is the rules that must never be broken.
- `DECISIONS.md`: why. Dated log, newest at the bottom.
- `OPERATIONS.md`: environments and steps a person does by hand.
- `DESIGN.md`: colours, type, components.

If two docs disagree, trust the code and the newer dated entry, and tell Caleb.

## Workflow

- Branch from `staging`, one scope per branch, PR into `staging`. Caleb merges. `main` only receives release PRs from `staging`.
- CI runs lint, unit tests with coverage floors, build and Playwright on every PR. Locally, run only what checks your change: full runs cost time and credits.
- After building a change to migrations or money paths, review that diff line by line before opening the PR. There is no separate reviewer.
- In the PR, say what you did not verify. Ask Caleb to test on a real phone before merging when Stripe, Telegram or iOS behaviour is involved.
- When behaviour or a decision changes, update the matching doc section in the same PR.

## Easy to get wrong

- Merging applies new migrations automatically, to staging from `staging` and to production from `main`. Never paste a migration into the SQL Editor.
- Vercel deploys at the same moment, so new pages can briefly run against the old schema. Keep migrations additive, and ship lock-down migrations separately, after the code that stops needing the old access is live.
- If something is reverted after its migration ran, revert the revert. Re-merging does not bring it back.
- Money is integer cents. `supabase/functions/_shared/booking.ts` and `src/lib/pricing.js` must agree.
- Listing addresses are private until a booking is confirmed.
- This repo is public. No secrets or personal data in code, docs, commits or PRs. Caleb sets secrets himself; never ask for a Supabase access token.

## Working with Caleb

He is a non-engineer founder. Use plain language, give one next step at a time, and push back when something is a bad idea. No em dashes in anything written for him or shown to users. UI copy is short lines, and fewer steps beats more explanation.
