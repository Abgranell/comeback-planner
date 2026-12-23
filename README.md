# Comeback Planner

**Try it: https://comeback-planner.abgvilatzara.workers.dev**

Been away from the gym? Comeback Planner reads your Hevy history, measures how you came back from earlier breaks, and answers one question: **what should I lift this week?** As you train, it replans from what you really lifted.

Built for [Hevy Labs](https://www.hevyapp.com/labs/), Insight category.

**Watch the demo (1:20, made-up training data):**

[![Watch the Comeback Planner demo on YouTube](screenshots/video.jpg)](https://youtu.be/5rQb72jFko4)

![Five weeks back after 47 days away, with a barbell loaded for week 1](screenshots/1-plan.png)

## Try it in a minute

1. Open the site and tap **Connect Hevy**. To look around first, use the example lifter that is already loaded.
2. Tap **Test it on your last break**. The plan is built only from what was known before that break, then compared with what you really lifted.
3. No break in your history? Choose "A break I'm about to take" under **Plan for**, or tap **See an example comeback**.
4. Tap **Enter what I lifted**, change a few numbers and see the plan adapt.
5. Tap **Save this week to Hevy**. You see every routine before anything is saved.

You can also load Hevy's workout export (CSV) instead of connecting. Saving routines to Hevy needs a connected account.

## What it does

- **Finds your breaks** and shows how strong your first sessions back were, and how long your lifts took to recover.
- **Plans the return** by blending a cautious rule of thumb with your own past comebacks. It shows both numbers, so you can see what your history changed.
- **Tests itself.** Replay an old break and get a verdict: too cautious, too heavy or about right.
- **Uses the routines you pick,** from your saved Hevy routines or workouts you have logged. By default it uses the sessions you did most before the break.
- **Replans from what you really lift,** exercise by exercise. New Hevy workouts fill in each week, and you can edit any number.
- **Listens to how it felt.** If something hurt, the next week is 10% lighter, the plan climbs from there, and you can leave that exercise out in one tap.
- **Saves a week to Hevy** as routines. Later weeks update the same routines and leave your others alone.

![An old break replayed, with a verdict on the plan](screenshots/2-replay.png)

![Past breaks and how strength came back after each one](screenshots/3-past-breaks.png)

| On a phone | After logging a week | Before saving to Hevy |
| --- | --- | --- |
| ![The plan on a phone](screenshots/4-phone.png) | ![Week 1 logged and the later weeks replanned](screenshots/5-replanned.png) | ![Every routine is shown before it is saved](screenshots/6-save.png) |

The screenshots use made-up training data.

## How the numbers work

| Step | Rule |
| --- | --- |
| Break | A gap in lifting of at least 14 days, or three times your usual gap if that is longer. A run doesn't end it |
| Your normal | The middle one of your top sets over up to six sessions in the last 56 days of training before the break, else older sessions, else the routine's own targets |
| Strength | Estimated one-rep max (Epley), sets of 12 reps or fewer, no warm-ups or drop sets |
| Back to old strength | First session at 97% of the median of your three best sessions before the break |
| Similar break | Between half and twice as long |
| Starting weight | A cautious rule of thumb by days off, blended with your own similar breaks. 5 points lower after illness, 10 after injury |
| After a logged week | Each lift you logged goes one step above what you did. A lift you didn't log waits at the same weight |
| Unlikely results | Anything far above your normal asks you to confirm, and never raises a weight by itself |
| Failed comebacks | Counted, and never used to make a plan shorter |

### What it can't tell you

- It sees what you lifted, not what you could have lifted. A light session may have been a choice.
- The starting rule of thumb is our judgement, not a study result. It is in `RULES` in `public/engine.js`.
- Lifts that never recovered in the log count as not recovered, so they can't flatter the average.
- It reads your latest 600 workouts, so older breaks may be missing.
- It is not medical advice. After an injury or serious illness, get clearance from a professional first.

## Privacy

Full policy: https://comeback-planner.abgvilatzara.workers.dev/privacy

- There is no database. Workouts pass through the server to your browser and are not kept there.
- Hevy tokens are held in an encrypted, HttpOnly cookie on your device. The client secret never reaches the browser.
- From connected accounts, notes, descriptions and photos are dropped before data reaches the page.
- Your choices, edits and any export file you load stay in your browser. **Disconnect** deletes the connection and what you entered for that plan.
- Fonts load from Google Fonts.
- Nothing is used to train AI.

It asks Hevy for two permissions: `read-workout`, to read your history, and `modify-routine`, to list your routines and save the plan.

## Run it yourself

Needs Node 22. There are no dependencies.

```sh
npm run dev    # http://localhost:8788
npm test
```

To connect real accounts, create an app in the [Hevy developer portal](https://developers.hevy.com/apps) with the two permissions above and the redirect URL `http://localhost:8788/auth/callback`. Copy `.dev.vars.example` to `.dev.vars` and fill it in. Never commit that file.

To deploy on Cloudflare Workers, import this repository in the Cloudflare dashboard, or run `npx wrangler deploy`. Then add `HEVY_CLIENT_ID` and `HEVY_CLIENT_SECRET` as secrets, and set the redirect URL to `https://<your address>/auth/callback`. `SESSION_SECRET` is optional; without it, the cookie key is derived from the client secret.

## How it is built

| Path | What it holds |
| --- | --- |
| `public/engine.js` | Finds breaks and builds the plan. Pure functions, no page code |
| `public/app.js` | The page |
| `public/csv.js` | Reads Hevy's workout export |
| `worker/index.js` | Hevy sign-in and a small proxy for the API |
| `test/` | Tests for all of the above except the page |

Built with help from Claude, an AI assistant. The app itself does not use AI; the plan comes from the rules above.

Not made by or affiliated with Hevy.
