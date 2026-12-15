# ADHD Focus Tracker

One stopwatch per task. Exactly one is running at any moment: starting a task stops the
previous one, and **Stop all** switches to the always-on **Relax** stopwatch. Every switch is
logged to a local SQLite file (`focus.db`) with second precision.

**Boxes**: cards live in boxes stacked top to bottom. Everything is arranged by dragging:

- Drag a card to reorder it, or drop it into another box. A dashed slot shows where it will land; Esc cancels.
- Drag a box by its header to move it up or down.
- **+ New box** adds one under the last box. Double-click a box name (or ✎) to rename it.
- Deleting a box moves its cards to the box above (or below, for the top box). The last box can't be deleted.
- Each box has its own "New task…" card, and its header shows that box's total for today.

**Tags** (left panel): create, rename (double-click or ✎), recolor, delete. Give each task card any
number of tags with its `+ tag` chip. **Analytics group time by tag, not by task:**

- Bar chart, week line chart, totals table: a task with several tags credits its full time to *each* tag.
- 24h pie: a multi-tag task's time is split evenly across its tags, so the slices add up to 24h.
- Relax is always its own group. Tasks without tags show up as **Untagged**.
- Tags are current state, not history: retagging a task (or deleting a tag) regroups that task's past time too.

**History** tab: fix the past when you forgot to switch cards. Pick a day and you see it as a timeline bar:

- Drag on empty space to add a session, then choose which existing card it belongs to.
- Drag a block to move it. Drag its edges to resize it.
- Click a block (or a row in the list) to set exact start and end times (seconds) or change its card.
- Delete turns the time back into Relax. Empty track means Relax; hatched means untracked or the future.
- Undo: the ↶ button or ⌘Z. Zoom: 24h, 12h, 6h, 2h. Drags snap to 1 minute; hold ⌥ for seconds.

Edits overwrite whatever was in that time range. Card totals and analytics update immediately.
Example: Work has been running since 9:00 and you were out 10–12. Add "Go out" over 10:00–12:00.
The result is Work 9–10, Go out 10–12, and Work 12–now, still running.

## Run

```bash
python3 server.py            # http://localhost:7431
python3 server.py --port 9000 --db ~/focus.db
python3 -m unittest test_db  # tests
```

No dependencies to install. Python stdlib only; React, Chart.js and Babel load from cdnjs.

## Layout

```
server.py              HTTP server: static files + JSON API (add routes with @route)
db.py                  schema, numbered MIGRATIONS, all SQL; enforces the one-running invariant
test_db.py
static/
  index.html           script load order (all modules share window.FT)
  lib/util.js          API client, time formatting, local day/week ranges
  lib/chart.jsx        <FT.ChartCanvas config=.../> Chart.js wrapper
  app.jsx              shell, tabs, 1s tick
  timer.jsx            stopwatch cards + CRUD
  tags.jsx             tag sidebar (CRUD) + per-card tag picker
  history.jsx          day timeline editor (drag/resize/create, exact-time form, undo)
  lib/datepicker.jsx   shared ‹ date › Today control
  analytics.jsx        date picker; renders every registered analysis
  analytics/aggregate.js   clip / sumByTask / buildBuckets / sumByBucket(PerDay) / rankBuckets
  analytics/registry.js    FT.registerAnalysis + ctx documentation
  analytics/*.jsx          one file per chart
```

## Adding an analysis

1. Create `static/analytics/myThing.jsx`:
   ```jsx
   FT.registerAnalysis({
     id: "my-thing",
     title: "Context switches today",
     Component: ({ ctx }) => {
       const n = FT.agg.clip(ctx.sessions, ...ctx.day.range).length; // context switches
       return <div className="clock">{n}</div>;
     },
   });
   ```
2. Add `<script type="text/babel" data-presets="react" src="analytics/myThing.jsx"></script>` to `index.html`.

See `registry.js` for everything in `ctx`.

## Data

```sql
tasks(id, name, color, is_system, created_at, archived_at)  -- Relax: is_system=1
sessions(id, task_id, start_ts, end_ts)                      -- end_ts NULL = running (exactly one)
tags(id, name UNIQUE NOCASE, color, created_at)
task_tags(task_id, tag_id)                                   -- many-to-many; cascades on tag delete
boxes(id, name, position, created_at)                        -- tasks.box_id, tasks.position = layout
schema_version(v)
```

All timestamps are UTC epoch seconds. Deleting a task sets `archived_at`, so history is kept.
Schema changes go in a new entry at the end of `db.MIGRATIONS`.

Ad-hoc queries:

```bash
sqlite3 focus.db "
SELECT t.name, SUM(COALESCE(s.end_ts, strftime('%s','now')) - s.start_ts) AS secs
FROM sessions s JOIN tasks t ON t.id = s.task_id
WHERE date(s.start_ts, 'unixepoch', 'localtime') = date('now', 'localtime')
GROUP BY t.name ORDER BY secs DESC;"
# per tag: JOIN task_tags tt ON tt.task_id = s.task_id JOIN tags g ON g.id = tt.tag_id, GROUP BY g.name
```

(This query assigns each session to the day it started. The UI splits sessions at midnight.)

```python
import sqlite3, pandas as pd
df = pd.read_sql("SELECT s.*, t.name FROM sessions s JOIN tasks t ON t.id=s.task_id",
                 sqlite3.connect("focus.db"))
```

## Layout API

- `POST /api/boxes {name}`, `PATCH /api/boxes/:id {name}`, `DELETE /api/boxes/:id`.
- `PUT /api/layout {boxes: [{id, task_ids}]}` sets box order and each box's card order in one go.
  It must list every box and every active task exactly once; otherwise it is rejected as out of date.

## History editing API

- `POST /api/paint {task_id, start_ts, end_ts}`: "I was doing X from a to b". It trims or splits whatever
  overlapped that range and merges touching sessions of the same task. Painting up to now makes X the running card.
- `POST /api/restore {from, to, sessions:[{task_id, start_ts, end_ts|null}]}`: replaces a range exactly.
  The History tab uses it for move and undo. A final `end_ts: null` means "still running".

Neither can touch the future. There is never any overlap, and exactly one session stays running.

## Behavior notes

- Time keeps counting through sleep or server downtime. The open session simply continues.
- The server's clock is the authority for timestamps. The page re-syncs on focus and every 60 s,
  so several open tabs stay consistent.
