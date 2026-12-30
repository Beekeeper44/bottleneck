# PL BottleNeck

Card data queues for Precision Labeling: Mis-match Set, Pending Data Issue, Customer Support.

    public/index.html   the app
    api/metabase.js     returns rows for questions 51382, 6310 and 7527 only
    api/clicked.js      passed / opened / just-fixed rows, shared by the team (Neon)
    api/fix.js          changes a card or set in Arena admin (admins only)
    api/history.js      everything changed from this app
    api/_admin.js       admin sign-in and requests, ported from Merge Category (Riftbound)
    api/auth.js         sign in, invites, users
    api/_auth.js        accounts and sessions
    api/_store.js       tables: mismatch_clicked, bn_fix_log

## Vercel environment variables

| Name | Value |
|---|---|
| METABASE_HOST, METABASE_API_KEY | already set |
| DATABASE_URL | Neon. Required now, sign-in needs it |
| SUPERTOKENS_CONNECTION_URI, SUPERTOKENS_API_KEY | link the same shared variables Merge uses |
| ADMIN_SESSION_MFA_DONE | true, same as Merge |
| SETUP_CODE | 16+ random characters. Lets Alan set the first password. Delete it after |

If Merge sets any other ADMIN_SESSION_* or CATEGORY_REVIEW_* variable, copy that too. METABASE_ALLOWED_IDS is no longer used.

## Fix

Pick a new set sport, a new card sport, or both. Open the pop-up from the Fix button or by clicking a
sport pill in the table. Fix selected does the same for many cards.

Set sport: saves the sport on the set and reads it back. It applies to the whole set.

Card sport: card type sport if needed, approve card type, rebuild label and slab images, approve review.
The review approval saves the sport on the card. The app reads the card back and only says done when admin shows it.

The order is Merge's: set sport, card type sport, approve card type, publish label and slab pictures, approve review.

Grades are locked. Overall, centering, corners, edges, surface and auto are read from the card right before the write,
sent back exactly as they were, and checked again after. If two sources disagree, nothing is written. If a grade
changed, the fix is reported as failed.

Slabs with the first label design (label version below 2) keep their existing pictures. They are not rebuilt.

Both: the set goes first. If the card part fails, the set change stays and a retry only does the card.

Admin's card record leaves out its set, card type, subset and parallel IDs. The app looks them up in the live
database (Metabase question 51415) right before every write, never from the card's last review, which can be out of date.
The filter ID in that question changes whenever it is saved in Metabase. The app reads it fresh each time.
The Metabase API key needs access to that question, in the same collection as 51382. If the lookup fails, nothing is written.

Each write first reads the live record and stops if it no longer matches the screen.
Every attempt is saved in bn_fix_log with who, what and any error.
Approvals show in admin as Alan Bailey, as they do from Merge.
For 24 hours after a fix the app shows the new sports itself, while Metabase catches up.

## Views

Cards shows each card's picture, subgrades, sports, order and value. Table shows the list. The choice is remembered.
Click a picture to open front and back with all details. Left and right arrows move between cards.
Pictures, subgrades, order and value come from question 51382.

## Suggestions

The first word of the set ID says which sport the set is (BB baseball, OP one piece, MS multi sport). The list is
CODES in public/index.html. If the code and the set's sport differ, the app suggests fixing the set. If they agree and
only the card is off, it suggests fixing the card. If the card type is off too, a person has to look (Riftbound excepted).
GL (Grail) and SPC (Special Pack) are pack types, so they suggest nothing.
MM, NS, AC and MISC are not used, because those sets are saved under many sports.

Fix selected shows progress: how many are finished, failed and left, the current step and the time left.

## Pass

Hides a mismatch that is correct, for everyone. "Passed (n)" lists them with Put back.
Opening a card with Click Me no longer hides it on Mis-match Set.

## History

The History tab lists every sport changed, every failed try, every pass and every put back: who, when, from, to.
It reads bn_fix_log. Rows are only added, never edited or deleted. Changes made directly in admin are not in it.
