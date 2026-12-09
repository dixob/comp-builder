# Scheduler QA and acceptance checks — December 9, 2026

## Result and scope

Agent-run QA and acceptance scenarios passed for the revised scheduler. This is
not a claim of stakeholder sign-off or physical iPhone/Android device testing.
Browser checks used the in-app browser at desktop width (1280 px) and phone
viewport widths of 390 px and 320 px. All availability edits used an isolated
local ScheduleHub and the actual roster; production player records were not used
for test writes.

## Issues addressed

- The old date header toggled a whole evening, while its six separate panels
  represented half-hour intervals. Each day is now one native button, so its
  background, date, time label, and status all toggle the same 8–11 PM window.
- Removed the half-hour calendar and drag-specific event handling. Retained the
  requested 8–11 PM default as one three-hour block; session recommendations
  still default to two continuous hours. Custom ranges remain optional.
- Larger group blocks distinguish full-evening availability from partial
  availability, including exact partial times in the details.
- Selected group details now refresh with shared records instead of retaining
  stale names after polling.
- Phone cards wrap into two rows instead of requiring horizontal scrolling.

## Browser acceptance scenarios

| Scenario | Observed result |
| --- | --- |
| Click blank padding inside a desktop day panel | Entire 8–11 PM evening enabled |
| Click the panel's time label or date | Same full-evening toggle; no nested action required |
| Space on a focused day panel | Toggles availability; Undo restores it |
| Click blank padding inside a phone panel | Entire evening enabled |
| Save and view a second open schedule | Shared values visible; a later change appeared through polling |
| Reload after saving | Full evenings and a custom two-hour interval preserved |
| 390 px and 320 px phone layouts | Body width equals viewport; all seven cards available without horizontal scrolling |
| Custom time initial values | 8 PM to 11 PM in selected time zone |
| Custom range with end before start | Rejected with a visible validation message |
| Save 8–10 PM custom range | Day says “Some time”; group details show exact interval |
| Review and remove a saved custom range | Interval removed; review panel remains open |
| Undo custom-range removal | Original range restored |
| Unavailable this week, then Undo | Whole week cleared, then both full evenings and partial range restored |
| Next week, Copy last week | Full-evening selections and partial custom range copied |
| No player selected | All editing day panels disabled |
| Browser error logs | No errors in either tested tab |

## Automated QA

`node --test tests/*.test.mjs`: **102 passed, 0 failed**.

The suite includes interval and daylight-saving handling, persistence, roster
validation, overlapping-session calculations, stale revision conflicts, retry
idempotency, in-flight edits, late polls, whole-evening toggles, rapid repeated
toggles, partial availability classification, and refreshed group details.

`node --check static/scheduler.mjs` and `git diff --check` passed.

Custom-time choices and stored intervals retain half-hour precision for backward
compatibility. The primary calendar contains no half-hour panels. Backend schema
and worker deployment are unchanged by this UI revision.

## Follow-up: two-week and month calendar

The subsequent UI revision replaces recommendations and verbose response text
with available-player chips, x/5 free counts, green panels at five full-evening
players, and green response checkmarks. The duplicate saved-time list and idle
sharing message are removed. Default navigation shows 14 days and advances 14
days; month navigation handles year boundaries. Custom time now replaces a day's
range and offers Clear day, so the removed review list is unnecessary.

Automated regression suite: **107 passed, 0 failed**. Added coverage for Monday-
first month alignment, leap years, six-row months, saving different weeks without
overwriting earlier weeks, partial-versus-full five-player readiness, two-week
navigation, and replacing/clearing custom times.

Browser checks on isolated local data verified:

- Four additional roster selections plus an existing selection produced 5/5 free,
  a green day, and the five matching player names in both calendar views.
- Response checkmark computed color is green (rgb 34, 197, 94); ready-day background
  is dark green (rgb 20, 83, 45). Selecting a day without five players does not make
  it green.
- December-to-January navigation, edits on January 8 and January 15, and persistence
  of both dates when the second week saved.
- Two-week mode showed 14 day panels; next navigation advanced January 11–24 to
  January 25–February 7.
- A custom 8–10 PM range appeared beside that player's name as partial availability.
- Month and two-week layouts fit 390 px and 320 px viewports without body overflow.
- Removed sections are absent, idle save status is empty, and browser error logs
  contain no errors.

These are agent-run acceptance scenarios, not physical-device testing or user
sign-off. All test availability writes remained local.

## Final mobile saving and synchronization pass

Calendar counts now show “5 free” instead of “5/5 free”; five or more still makes
the panel green. Fixed month-calendar taps in Group overlap: when a roster player
is selected, tapping a date toggles that player's full Eastern evening and shows
“✓ You”. With no selected identity, group inspection remains read-only. Two-week
Group overlap remains an inspection view; My availability edits those day cards.

Two isolated browser pages at 390 px and 320 px used the actual ScheduleHub with
a separate local data file. No production availability was edited during QA.
Verified through UI actions and automatic polling, without refreshing the observer:

- A day tap saved, appeared in the other page's count and player list, and survived
  reloading the editor.
- Turning the day off saved and removed it from the observer's count and list.
- Month taps worked directly in Group overlap, including the smaller 320 px view.
- Saving dates in separate weeks preserved both selections after reload.
- A second player's month edit propagated back to the first page, verifying sharing
  in both directions.
- Neither phone viewport had body overflow; neither page logged JavaScript errors.

Automated suite: **109 passed, 0 failed**, including new tests for editing from
month Group overlap and preventing edits when no identity is selected. These are
browser viewport checks, not a claim of testing physical iOS or Android devices.

## Two-week Group overlap editing

Extended the same direct toggle behavior to two-week Group overlap. Both views
now save the selected player's availability on a day tap and show “✓ You”.
No identity means read-only inspection. A 390 px browser check verified enabling
a second-week day, automatic saving, the matching available-player list, reload
persistence, and disabling it again. All writes used isolated local storage.
Automated suite: **110 passed, 0 failed**.

## Selected-date player status

Replaced the period-wide response checkmarks with availability for the selected
date. The heading names that date; each player shows “✓ Available” for the full
8–11 PM Eastern slot or “Not marked”. Weekly response metadata does not imply
availability on other dates. The selected date remains stable during refresh.

A 390 px browser check verified December 11 and 12 showed different player
statuses, and selecting December 18 in month view showed only that date's
available player. Test writes used the isolated local ScheduleHub.
Automated suite: **111 passed, 0 failed**, including a regression check that
weekly response metadata cannot mark another evening available.

## Three-state responses and one shared month calendar

The sole view is now the shared month calendar. Removed My availability, the
two-week view switch, and Copy schedule link. With a roster name selected, day
taps cycle Available → Unavailable → Not answered and autosave. The roster list
shows these three states for the selected date. Existing availability is retained;
legacy weekly response metadata never becomes an unavailable response.

Explicit unavailable slots use the same durable revision and retry mechanism as
availability. The server validates full 8–11 PM Eastern slots, rejects contradictory
responses, preserves other weeks, and supports older clients without erasing
explicit negatives inadvertently.

Browser checks at 390 px and 320 px verified saves, reload persistence, and the
three-tap cycle. A second browser page observed unavailable and cleared responses
through automatic updates without reloading. The 320 px month layout had no
horizontal overflow. All QA writes used the isolated local ScheduleHub; production
availability was not edited. Automated suite: **118 passed, 0 failed**.
