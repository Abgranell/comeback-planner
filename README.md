# Comeback Planner

Been away from the gym? Comeback Planner reads your Hevy history, looks at how you came back from earlier breaks, and gives you a week-by-week way back to your normal weights. Built for Hevy Labs, Niche solution category.

![Your plan](screenshots/1-plan.png)

## What it does

- **Finds your breaks** and shows how strong your first sessions back were, and how long your lifts took to recover.
- **Plans the return** from your own sessions and normal weights, with fewer sets and lighter loads at first.
- **Uses the routines you pick,** from your saved Hevy routines or workouts you have logged. By default it uses the sessions you did most before the break.
- **Replans from what you really lift.** New Hevy workouts fill in each week, or you can enter or edit the numbers. Each lift then continues one step up from what you did, so the plan gets shorter or longer.
- **Adjusts to you.** Say a week felt easy, too hard or that something hurt, and the later weeks change.
- **Replays an old break.** The plan is built only from what was known before it, next to what you really lifted.
- **Saves a week to Hevy** as routines, after showing you each one. Later weeks update the same routines.
- **Works if you are not on a break:** plan one you are about to take, or replay an old one.

You can also load Hevy's workout export (CSV). It is read in the browser and never uploaded.

There is a made-up lifter to explore without connecting an account.

## How the numbers work

| Step | Rule |
| --- | --- |
| Break | A gap of at least 14 days, or three times your usual gap if that is longer |
| Your normal | Median top set over up to six sessions in the 56 days before the break, else older sessions, else the routine's own targets |
| Strength | Estimated one-rep max (Epley), sets of 12 reps or fewer, no warm-ups or drop sets |
| Back to old strength | First session at 97% of the median of your three best sessions before the break |
| Starting weight | A cautious rule of thumb by days off, blended with your own similar breaks |
| After a logged week | Next week is one step above what you did, lift by lift. A week with no training repeats |
| Similar break | Between half and twice as long |

Lifts that never recovered in the log count as not recovered. The rule of thumb is our judgement and not a study result; it is in `RULES` in `public/engine.js`. The app cannot tell a deliberately light session from lost strength. It is not medical advice.

## Privacy

There is no database. Workouts go through the server to your browser and are not kept. Hevy tokens are held in an encrypted, HttpOnly cookie on your device. An export file you load is kept in that browser until you remove it. From connected accounts, notes, descriptions and photos are dropped before data reaches the page. Nothing is used to train AI.

## Run it

Needs Node 22. There are no dependencies.

```sh
npm run dev    # http://localhost:8788
npm test
```

To connect real accounts:

1. Create an app at https://developers.hevy.com/apps with the scopes `read-workout` and `modify-routine`, and the redirect URL `http://localhost:8788/auth/callback`.
2. Copy `.dev.vars.example` to `.dev.vars` and fill it in. Never commit that file.

To deploy on Cloudflare Workers, run `npx wrangler deploy`, then `npx wrangler secret put` for `HEVY_CLIENT_ID` and `HEVY_CLIENT_SECRET`. `SESSION_SECRET` is optional; without it, the cookie key is derived from the client secret. Set the app's redirect URL to `https://<your address>/auth/callback`.

Not made by or affiliated with Hevy.
