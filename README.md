# Comeback Planner

**Try it: https://comeback-planner.abgvilatzara.workers.dev**

Been away from the gym? Comeback Planner reads your Hevy history, looks at how you came back from earlier breaks, and gives you a week-by-week way back to your normal weights. As you train, it replans from what you really lifted.

Built for [Hevy Labs](https://www.hevyapp.com/labs/), Niche solution category.

![A four-week plan after 47 days away, with a barbell loaded for week 1](screenshots/1-plan.png)

## Try it in a minute

1. Open the site and tap **Connect Hevy**. To look around first, use the made-up lifter that is already loaded.
2. Not on a break? Under **Plan for**, choose "A break I'm about to take", or replay an old break.
3. Tap **Choose routines** to pick what goes in the plan.
4. Tap **Enter what I lifted** and change a few numbers to see the plan adapt.
5. Tap **Send this week to Hevy**. You see every routine before anything is saved.

You can also load Hevy's workout export (CSV) instead of connecting. Saving routines to Hevy needs a connected account.

## What it does

- **Finds your breaks** and shows how strong your first sessions back were, and how long your lifts took to recover.
- **Plans the return** from your own weights, with lighter loads and fewer sets at first.
- **Uses the routines you pick,** from your saved Hevy routines or workouts you have logged. By default it uses the sessions you did most before the break.
- **Replans from what you really lift.** Workouts logged since your return fill in each week, and you can edit any number. The plan gets shorter or longer to match.
- **Listens to how it felt.** Say a week was easy, too hard, or that something hurt, and the next weeks change.
- **Replays an old break.** The plan is built only from what was known before it, next to what you really lifted.
- **Saves a week to Hevy** as routines. Later weeks update the same routines and leave your others alone.

![How strength came back after two past breaks](screenshots/2-past-breaks.png)

![Week 1 done at 85% instead of 80%, and the later weeks replanned](screenshots/3-replanned.png)

## How the numbers work

| Step | Rule |
| --- | --- |
| Break | A gap of at least 14 days, or three times your usual gap if that is longer |
| Your normal | Median top set over up to six sessions in the 56 days before the break, else older sessions, else the routine's own targets |
| Strength | Estimated one-rep max (Epley), sets of 12 reps or fewer, no warm-ups or drop sets |
| Back to old strength | First session at 97% of the median of your three best sessions before the break |
| Similar break | Between half and twice as long |
| Starting weight | A cautious rule of thumb by days off, blended with your own similar breaks. Lower after illness or injury |
| After a logged week | Next week is one step above what you did, lift by lift. A week with no training repeats |

### What it can't tell you

- It sees what you lifted, not what you could have lifted. A light session may have been a choice.
- The starting rule of thumb is our judgement, not a study result. It is in `RULES` in `public/engine.js`.
- Lifts that never recovered in the log count as not recovered, so they can't flatter the average.
- It is not medical advice. After an injury or serious illness, get clearance from a professional first.

## Privacy

- There is no database. Workouts pass through the server to your browser and are not kept there.
- Hevy tokens are held in an encrypted, HttpOnly cookie on your device. The client secret never reaches the browser.
- From connected accounts, notes, descriptions and photos are dropped before data reaches the page.
- Your choices, edits and any export file you load stay in your browser.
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
