# Give Ultron a brain (Google Drive + Claude connectors)

## Be clear about where things run

- **Claude** (the desktop app) is where your **connectors** live: Google Drive, Stripe,
  Google Analytics, your CRM. Claude can read them.
- **The Ultron app** on your desktop can't use Claude's connectors. It reads its own brain:
  five small files in `data/brain/` (clients, content, money, team, personal).

So the bridge is simple: **Claude reads your tools, then writes what it learned into Ultron's
brain files.** Ultron reads those files every time you ask something.

## Step 1: connect your tools in Claude

In the Claude desktop app: **Settings > Connectors**. Connect Google Drive, and whatever your
business runs on (Stripe for money, Google Analytics for traffic, your CRM for leads).

## Step 2: paste this into Claude Code, inside your `ultron` folder

```text
I want you to understand everything in my Google Drive. Leave no page unturned.

Then write what you learned into Ultron's brain, sorted into departments, as short bullet
points (one fact per line, with numbers and names, no fluff):
- data/brain/clients.md   clients, leads, deals, who owes what, who needs a follow-up
- data/brain/content.md   videos, posts, ideas, what performed best and worst
- data/brain/money.md     revenue, costs, invoices, prices, monthly numbers
- data/brain/team.md      people, roles, who's doing what
- data/brain/personal.md  everything else about me
If Stripe, Google Analytics or my CRM are connected, add their latest numbers to the right
department too. Keep each file under 300 lines: newest and most important facts first.
Don't copy passwords, API keys or bank details into these files.
```

The first two lines are the ones from the video. The rest tells Claude where to put it.

## Step 3: keep it fresh

Paste this whenever you want Ultron up to date (once a week is plenty):

```text
Refresh Ultron's brain: check my Google Drive and connected tools for anything new since
the last update and add it to the right file in data/brain/. Remove facts that are no
longer true.
```

## Other ways to feed it

- Say **"Ultron, remember that Acme pays on the 15th"**. It files it in the right department.
- Drop notes in a folder and run: `.venv/bin/ultron brain import ~/path/to/notes`
- See what it knows: `.venv/bin/ultron brain show`

## Why departments?

When you ask **"what should my next YouTube video be?"**, Ultron only reads the **content**
department. Fewer, better facts in front of the model means a better answer.
