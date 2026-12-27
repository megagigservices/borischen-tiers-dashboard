# Boris Chen Fantasy Football Tiers Dashboard & Trackable Draft Kit

A fast, beginner-friendly interactive web dashboard built directly on top of [Boris Chen's](https://www.borischen.co/) live Fantasy Football Tier rankings (`borisachen/fftiers`).

## Key Highlights

- **Zero Maintenance for Boris:** Reads live CSV files directly from Boris Chen's existing public S3 bucket (`https://s3-us-west-1.amazonaws.com/fftiers/out/`) with 15-minute caching and resilient fallback snapshots—no changes needed to his R/cron pipeline.
- **Weekly Tiers Dashboard (Start / Sit):**
  - Unified **Standard / 0.5 PPR / Full PPR** selector (replaces 15+ separate menu pages).
  - **"Who Do I Start?" Quick Compare:** Compare 2–4 players side-by-side with clear tier-gap verdicts.
  - **Card View & Interactive Boris Chart:** Toggle between beginner-friendly tier cards and an interactive hoverable error-bar scatterplot (`Best Rank` to `Worst Rank` with `Avg Rank`).
  - **My Roster Pinning:** Star your players once to highlight them across every position tab.
- **Trackable Draft Kit (Zero Login):**
  - One-click **Taken** and **+ My Team** tracking with instant **Undo**, **Target Stars**, **Do-Not-Draft**, and personal player notes.
  - **Live Tier-Drop Alerts:** Automatically alerts you when only 1–2 players remain in a top positional tier.
  - **My Team Roster Tracker:** Visual starter & bench slots (`QB`, `RB`, `WR`, `TE`, `FLEX`, `K`, `DST`, `BENCH`) plus best available by position.
  - **Zero-Login Persistence & Sharing:** Auto-saves locally in the browser and generates short **View-Only** or **Cross-Device Sync** links with no account required.
  - **Print-Friendly Cheat Sheet:** Clean print stylesheet for in-person drafts.
- **1-Click Sample Demo Mode:** Preview a mid-draft board or sample weekly roster instantly at any time of year.

## Running Locally

```bash
npm install
npm start
# Open http://localhost:8080
```

## Portable Architecture (Cloud Run or Vercel)

- All Boris Chen S3 fetching lives in [`lib/s3Tiers.js`](lib/s3Tiers.js).
- All Draft Kit storage lives behind [`lib/kitStore.js`](lib/kitStore.js) (Firestore on Google Cloud, or `STORAGE_MODE=memory` / portable adapter for other hosts).
