# Brooke's Jewel Box

A jewelry collection app built for VoiceOver on iPhone. Brooke keeps her
collection with tags, plans sets (with optional piercing slots), and keeps a
wish list. Randy can read her collection and wish list and send suggestions
from any app's Share menu on Android; she gets a notification for each one.

Live: https://randynallen-ux.github.io/jewel-box/ (practice copy: add `?demo`).
Setup steps for the two logins: [SETUP.md](SETUP.md).

## How it's built

- Plain HTML, CSS and JavaScript modules, no build step, served by GitHub Pages.
  A service worker (`sw.js`) loads network first, so updates show on the next open.
- Supabase for logins, data and server functions. `js/config.js` holds the
  project address and publishable key; row-level security decides what each
  login sees.
- Usernames are turned into `name@jewelbox.invalid` addresses. Only addresses on
  `public.allowed_members` can get a login (one owner, one helper).

## Accessibility rules the code keeps

- Every screen has one `h1`; focus moves to it on every screen change, and Back
  returns focus to the item that was opened.
- Every change is confirmed through a polite live region (`#status`); errors go
  to `#alert`.
- Buttons name their target ("Delete Gold hoops", "Remove tag gold").
- No dropdowns: existing tags are offered as buttons while typing, so one tag
  never splits into "stud" and "studs".
- Text follows the phone's text size (`font: -apple-system-body`).

## Files

| Path | What it is |
|---|---|
| `js/app.js` | screens, routes, actions |
| `js/data.js` | Supabase calls, plus the in-browser practice copy with the same methods and rules |
| `js/util.js` | search, tag matching, piercing labels, share parsing |
| `js/push.js` | notification permission and subscription |
| `supabase/migrations/` | schema, security policies, and rule triggers, in order |
| `supabase/functions/` | `sign-up`, `reset-password`, `notify`, `push-key`, `read-link` |
| `tests/` | `node --test tests/*.test.mjs` (Node 23.6 or newer) |
| `tools/make_icons.py` | draws the icons (Pillow) |
| `.github/workflows/keep-awake.yml` | twice-weekly ping so the free project never pauses |

## Database rules worth knowing

- A piece fills at most two slots in one set (a pair of earrings); a piece in a
  slot leaves the set's other pieces (`set_slots_rules`, `set_pieces_rules`).
- Tags are case-insensitive per owner; renaming a tag onto an existing name merges them.
- Suggestions: only the helper sends, the owner is filled in by a trigger, and
  only the status can change, once (`suggestions_before_insert/update`).
- Functions that need elevated rights live in the `private` schema, which the
  API doesn't serve; the public names are plain wrappers.
- The server functions check the caller themselves, so they're deployed with
  `verify_jwt` off.
