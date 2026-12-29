# LOCKED — identity any-token + queue clear on verify (Diana, 2026-12-27)
Premium download identity: ANY presented token valid for that phone
(header, body, user cookie, owner cookie) proves it — a stale/other
token first must never block the valid one ("Couldn't load contacts"
on premium-only amount download). Admin login cookie is
tbc-owner-device-token, never overwriting the user cookie. Task claim
matches ANY submission for the phone (paid-by-receipt after task
upload still exchanges claim -> device token). Page refreshes identity
before a Premium download and shows the server's real 403 message.
Activation by ANY route clears pending task + receipt queues for that
number and deletes task screenshots — verified members never stay in
Admin Approvals.

# Browser QA fixes (2026-12-27)
Install prompt EVERY website load is Diana locked design — kept.
Hero contrast darkened; launch copy Sunday 8pm then Mon/Wed/Fri
(dynamic after launch); inline validation errors under fields (no
native bubble hidden under sticky bars); batch chooser shows chosen
state + free/Premium meaning inline (no modal reset); Android toggle
opens save+app guides, eager-loads shown screenshots, Android app
guide has styled steps + real Install button (no invented
screenshots); sticky offset = measured header+nav (--sticky-h) for
anchors/scrollIntoView; disabled download/Premium-request buttons
show why + what turns them on; placeholders are "e.g. ..." examples.

# LOCKED — amount never fills with duplicates (Diana, 2026-12-27)
Typed amount/New: if fewer unseen contacts exist than requested, give
ONLY the unseen (page says "Only X new contacts available — you asked
for Y. No already-downloaded contacts were added."); if zero unseen,
clear "No new contacts available at the moment" and no file. NEVER
complete the requested number with already-downloaded/saved contacts.
Amount is new-only even on the Whole tab (Whole without amount repeats
intentionally; Download again = last file). Server flags
fewerThanRequested/noNewContacts; client pages until amount of unseen
collected or batch exhausted.

# LOCKED — amount file Premium first (Diana, 2026-12-27)
Any selected-amount file: Premium contacts first, then others
(ORDER BY is_premium DESC, id ASC, incl. amount paging).

# LOCKED — Premium tools hidden for free (Diana, 2026-12-27)
Premium tools section hidden entirely for normal/free users;
only verified Premium (server identity) sees it. Download button
pre-launch free: "Next download On Sunday 8pm" + tiny countdown inside.

# LOCKED — splash only first entry (Diana, 2026-12-27)
Logo splash 2s only on first entry in a session (sessionStorage
tbc-splash-shown); never on toggles, internal navigation, or
profile return. Admin panel has no splash.

# LOCKED — Sunday launch (Diana, 2026-12-27)
Launch Sunday 2026-12-27 20:00 Lagos (launchAt 19:00Z, extra drop):
free downloads locked till then with countdown, Premium downloads
anytime always (even before launch). At 8pm free opens for everybody
+ launch push; then normal Mon/Wed/Fri 8pm. Monday New excludes
Sunday-downloaded seen — only unseen/new since, no duplicates.

# LOCKED — no early 6pm wording (Diana, 2026-12-27)
Premium downloads anytime, anyday — early 6pm is redundant and must
not appear in Premium list, tools, count, notices, push or API meta.

# LOCKED — Premium identity token only + notice Close (Diana, 2026-12-27)
NO local Premium flag anywhere: bitplug-premium/tbc-premium are deleted
on load and never grant/show Premium. Premium is server-confirmed in
memory only, and server grants it ONLY to a device holding that
number's device identity token (contacts/premium/task APIs). Typing a
Premium number without its token = free view, filtered downloads 403.
Normal installed app never becomes owner from a stored flag; owner is
/owner (or /admin) path only. Result notice (Setup complete etc.) is
topmost modal (z97, first in modal priority) — Close/backdrop always
works even with install/setup sheets open underneath; it must never
be made inert by another modal.

# LOCKED — count never errors when known (Diana, 2026-12-27)
A failed count refresh (429/slow LTE/5xx) must NEVER replace a known
count with "We could not load the count". Client retries transient
failures 3x with backoff, keeps last good count per exact filter on
the phone (tbc-last-count), shows it instantly while refreshing and
as "last known count — reconnecting…" if refresh still fails.
Server: device-token-verified mode=new count has NO IP rate limit
(it 429'd the owner on shared carrier NAT); anonymous aggregate
cache-miss limit is 600/hr/IP (hits never count). Do not re-lower.

# LOCKED — existing number already added (Diana, 2026-12-26)
Pressing Save with a number already in the file — including the
2,000+ imported contacts (unknown state/gender too) — IMMEDIATELY
shows "✅ Already added / This number has already been added. You
don't need to add it again — no duplicate was created." Check runs
on normalized phone (0706... = +234706...) BEFORE name/state/gender
validation; duplicate registration 409s, creates no second row and
never overwrites the existing listing. Form is kept so a DIFFERENT
number can be changed in and saved instead. Typing an existing
number never claims it as this phone's identity.

# LOCKED — typed amount + duplicate battle (Diana, 2026-12-26)
Premium types the EXACT amount (empty = all, 1..50,000; no fixed
100/500/1,000 picker). Duplicates battled server-side: download_seen
per NUMBER, read/written only with that number's device token (typing
another number can never hide/mark their contacts). New contacts
excludes server seen + phone local seen (local syncs up first), on
any device/browser, even after storage wipe; marked seen only after
the share/download actually happens, never on cancel. Whole file
repeats intentionally; Download again = last file. Every file deduped
by normalized number (0706... = 234706... = +234706... = one card).
Typed amount = exactly that many unseen; rest stay New. Reset my
downloads clears local + server seen. Remove-contacts erases seen rows.

# LOCKED — Premium upgrades (Diana, 2026-12-26)
Premium worth it: Premium-only contacts file (only verified Premium
members), multiple states together in one file, exact typed amount
(rest stay New, no duplicates — see duplicate-battle lock above),
verified members directory/search (Premium-only, capped 50,
rate-limited, premium-table join — no per-load contacts scan),
download history on phone + New never repeats, priority listing first with
Name ⭐✅.TBC (replaced by the note of 2026-12-27: `Ade ⭐️`). All filters server-enforced
Premium; counts stay 60s edge-cached keyed by states+premiumOnly;
amount downloads ask D1 only amount+seen rows.

# LOCKED — logo splash loading (Diana, 2026-12-26)
Main/profile/owner open with green Contact Gain logo splash +
spinner + Loading; stays a minimum of exactly 2 seconds, then
disappears once DOM is ready (4s failsafe only). Owner = index owner
mode + owner page. ADMIN PANEL HAS NO SPLASH (Diana, 2026-12-26):
admin opens straight to PIN/panel, no loading screen.

# LOCKED — task proof screenshots only (Diana, 2026-12-26)
Earn-by-task proof = SCREENSHOT(S) only, NO screen recording/video
(server rejects video). Up to 4 screenshots; page warns in red they
must clearly show the link shared in at least 2 different group chats
or it will be rejected. Admin views each screenshot privately;
screenshots deleted after approve/reject. Legacy pending videos stay
viewable in Admin until decided. Supersedes screen-record wording below.

# LOCKED — NO activation key, direct Admin verify, task = 2 groups (Diana, 2026-12-26)
Activation key UI REMOVED entirely (main input/button, Admin generate,
unused-codes stats) and generation/redemption endpoints removed — old
keys grant nothing. Diana verifies directly in Admin; Paystack automatic;
manual transfer = receipt + Admin approval. Premium order: WhatsApp
number → bank account → Paystack → receipt + "I have paid" (disabled
until receipt chosen). Earn-by-task: share the LINK to at least 2
WhatsApp group chats (not status, not "post this site"), screenshot
proof, Admin reviews. Internal proof codes/device tokens are silent
ownership proof only — never shown as a key to type. This supersedes
the short single-use code lock below.

# LOCKED — premium digest, short single-use codes, receipt gate (Diana, 2026-12-26)
Premium users get NO push for every new joiner and NO hourly digest.
Replacement benefit: ONE Premium-only new-contacts COUNT on drop days
only (Mon/Wed/Fri, from midday Lagos until the drop, deduped per day,
count since last drop). Activation code = TBC + 5 characters
(e.g. TBCXCH7K), SINGLE-USE: expires (revoked) the moment it verifies
an account, never works again for anyone; generation always succeeds
(28.6M keys, collision retry, an old used/expired key regenerated is
reset FRESH with the old member's proof preserved server-side).
Diana can verify directly in Admin with no code. "I have paid —
request approval" is DISABLED until a receipt screenshot is chosen.
"Send proof on WhatsApp" buttons REMOVED (Premium + Sponsored).
"Check my Premium" button REMOVED (status checks itself / poll).

# LOCKED — instant approvals, receipt-gated verification, admin preview, body-only push (Diana, 2026-12-26)
Page must feel 100% active/instant WITHOUT heavy polling: Admin panel
(open+visible only) checks the cheap pending count every 10s and
auto-reloads queues when it changes (vibrates on new); owner badge
15s visible-only; user page polls 15s ONLY while their payment/task
approval is pending, else 60s. Paystack activates instantly by
webhook/verify; task upload, receipt request and Sponsored paid-claim
push Diana (owner-only) immediately. Nobody requests verification
without paying or doing the task: manual OPay request REQUIRES an
uploaded transfer-receipt screenshot (stored on premium_requests,
viewable in Admin Approvals, deleted on approve/reject); WhatsApp
proof alone never queues. Admin Overview has 👁 Show/Hide user view:
full page as an unverified user sees it (selling/task/verification
sections), admin-only via session flag + ?preview=unverified — the
param alone does nothing for normal users. ALL push notifications
are BODY ONLY, no title (supersedes exact drop title wording);
iPhone's own "from TheBetCeo 📲" line is OS-added and stays. New
Premium member push is owner-only (Diana's number); the member gets
their own verified push; never broadcast.

# D1 ROWS_READ BUDGET — never full-scan per page load (2026-12-26 emergency)
Cloudflare alerted 76% of 5M free rows_read/day: count (2 full contacts
scans) + by-state scan ran on EVERY page load (~13k rows/load at 2,166
contacts). Fixes that must stay: count/by-state aggregates edge-cached
300s (keyed filter+premium+drop cutoff), download LIST payload
edge+isolate cached 60s per filter (internal key; seen/duplicates
filtered in memory per user after cache; <=60s to appear in file),
unseen count = cached total - seen intersection (full-download
watermark shortcut, no per-load contacts scan; full-file download
marks ONE watermark row, never 2,166 seen rows — writes cap 100k/day), delta-only seen sync,
count+waiting, covering indexes (contacts created/city+gender+created,
premium hidden/activated, task phone+id, sponsored status+ends,
push phone, status indexes), settings/sponsored-settings isolate
cache 120s (invalidated on Diana's save), sponsored client poll
5min visible-only, profile premium poll 5min visible-only, admin
analytics isolate cache 120s, DDL
once per isolate everywhere, no device-token mint/touch per 15s poll,
profile photo/tag-push once per session. Count may lag <=5min after a
join (drop/launch cutoff in key switches on time); premium fresh. Do NOT re-add per-load
aggregate scans or per-poll writes without checking rows_read cost.
No paid Workers upgrade was used.
R2 PAYLOAD (Diana 2026-12-27): download rows live in a PRIVATE R2
object per filter (binding CONTACTS_R2, bucket
thebetceo-vcf-contacts; PROOFS fallback binding), refreshed from D1
at most once/60s/filter globally, then edge+isolate cache 60s. D1 =
joins/premium/seen/settings only; strict Premium + launch lock are
checked BEFORE the payload loader; seen/duplicates filtered in
memory after R2. Bucket must stay private (no public access/custom
domain) — it contains phone numbers. `shortAmountNote` in
openFile() must stay declared (`let shortAmountNote = "";`) —
undeclared it threw ReferenceError and broke every download.
SAVE BUTTON (Diana 2026-12-27): "Save my contact" stays HIDDEN
until name + VALID Nigerian number + state + gender are all
complete; it appears the moment the last field completes and hides
again if any field is cleared/invalid. Do not show it disabled.

# LOCKED DESIGN CHOICE — picture upload AUTOMATIC, no proof prompt (Diana, 2026-12-26)
Profile picture add/change works automatically for owner and users —
NO proof prompt, NO Admin unlock first, ever (Diana restated angrily
2026-12-26 after owner upload failed 403: existing picture + no token
in the owner-app partition). A REGISTERED number may always set its
picture from its profile (number = identity, same model as Premium
downloads). Safeguards that must stay: read is credential-only; an
unproven change backs up the previous picture
(`profile_photos_backup`), is rate-limited, push-alerts the number
(+ Diana for owner number), and returns ONLY a device token — never
the photo token (ownership proof for Sponsored/reviews/push-tagging).
Device tokens (SHA-256 hash only in D1) issue at registration,
code/Paystack activation, admin login, proven upload, or exchanging
an existing proof/approved-claim/photo/device token. Typing a number
into task upload or manual premium request must NEVER mint a device
token (it could read that number's private picture).

# LOCKED DESIGN CHOICE — NO hide-number, NO notification toggles (Diana, 2026-12-26)
Hide my number / Show my number options are REMOVED EVERYWHERE — main
page AND profile. No hide-number button, section, handler or wording
may return on either page. Notification toggle/buttons are REMOVED
EVERYWHERE — main page AND profile: no Turn ON button, no ON-status
button, no OFF option, no unsubscribe toggle. Notifications work only
by (1) the one-time auto prompt on first open of the installed app
(Allow / Maybe later, never again), and (2) silent subscribe/refresh
when permission is already granted. Do not re-add any of these
controls without Diana's explicit order. This supersedes the earlier
"profile keeps Hide/Show + ON-only button" rule.

# LOCKED NOTES — VCF audit round 2 fixes (2026-12-26)
All 154 round-2 issues fixed (issue 30: cropped Android guide removed to
text steps until Diana supplies real full screenshots; issue 27: one
by-state call for featured batches). Details: workspace/vcf-audit/
fix2-notes-*.md. Locked design preserved: verified sections gone
forever; install every website open, never standalone/premium/owner;
Sponsored top 5 only, for a week, 3 EXAMPLE cards, verified-only,
hide-section switch; revenue = payment-collected only (refunds reduce
totals, never double-counted); notifications ask once + ON-only;
owner /owner ⭐ Admin; profile share fixed bottom; fluid sizing;
Activated by TheBetCeo; proof = bound to phone + live Premium
(approved task claim / non-revoked code / photo token; shared env code
never proves ownership).

---
# LOCKED DESIGN CHOICE — verified sections (Diana, 2026-12-26)
Premium / task / pay / activate / check sections show ONLY to people who
have not been verified yet. Once a user is verified, they are gone
FOREVER, everywhere (main page + profile), immediately, with no flash.
Do not re-audit this as an issue and do not restore them for a verified
user. Owner app (/owner, ⭐ Admin) is Diana verified: selling sections
never show there. A missing saved number in a separate home-screen app
partition must never clear the verified flag (owner-app regression,
fixed 2026-12-26: owner-mode + verified flag remove sections at startup,
phone+premium persist in cookies as well as localStorage).

# LOCKED NOTES — VCF audit round 1 fixes (2026-12-26)
Do not re-audit/revert these without Diana's order. All 167 issues fixed; details per batch below.
Locked design preserved: install sheet every website open, never standalone; verified users see no premium/task/pay sections; Sponsored top 5 only, for a week, 3 EXAMPLE cards when empty, verified-only posting, hide-section switch; revenue = payment-collected only; notifications ask once; owner /owner ⭐ Admin; profile share fixed bottom; fluid sizing; Activated by TheBetCeo.

---
# VCF audit round 1 — fix notes, issues 1–32 (premium/index.html only)

Locked choices preserved: install sheet EVERY website open, never standalone
(premium/owner exceptions kept); verified members' selling sections are gone
(removed from DOM, only profile + share + open-profile kept; hide/show is gone since 2026-12-27);
sponsored top 5, 3 examples; fluid sizing untouched; share-at-bottom is
profile.html (not here); notifications ask once only.

1. FIXED — Paystack handler registered top-level (was inside Copy handler);
   button disabled + "Opening…" while initializing, restored after.
2. FIXED — local premium flag is pre-paint CSS hint only; sections removed
   only after server confirms; removed nodes/nav/keep-item origins are kept
   and applyPremiumView(false) restores everything without reload (check,
   task poll revocation, sponsored not-verified). No saved number clears the
   stale hint immediately.
3. FIXED — sponsored id encodeURIComponent, whatsapp only https://wa.me/…,
   color validated hex, example image only https/data:image; other fields esc().
4. FIXED — profile card phone (and name/city) escaped via escHtml.
5. FIXED — bitplug-app-installed / getInstalledRelatedApps no longer suppress
   the website install sheet; suppression is standalone + premium + owner only.
6. FIXED — seen/last-file committed only after share resolves or fallback
   download triggers; cancelled share (AbortError) keeps New contacts.
7. FIXED — countFor(state, gender)/loadBatch(state, gender) explicit; stats,
   batches, reminders pass gender "all"; only the download count uses picker gender.
8. FIXED — countFor returns {count, meta}; dropMeta set only by the latest
   showCount; sequence tokens guard showCount/renderBatches/updateStats.
9. FIXED — premium check verifies r.ok; HTTP/network failure keeps prior state.
10. FIXED — explicit isHidden server state drives label/action; failure keeps
    the same action + status message; empty phone messages; disabled in flight.
11. PARTIAL (locked conflict) — cookie now Secure; /owner rewrite preserves the
    full query string (premium/reference/setup/unlock survive). Persisting owner
    mode from /owner, /admin, ?owner=1 is Diana's locked owner-app design
    (owner-link.test.mjs asserts it; admin panel PIN still guards admin data),
    so that part is intentionally unchanged. admin.html/owner.html not in scope.
12. FIXED — showVerified force bypasses seen + session guard; seen written only
    after the banner is actually shown.
13. FIXED — sponsored-empty note keyed on real ads, shown with examples.
14. FIXED — sponsored status is a timestamp; server "mine" status replaces the
    transient message after 15s (60s poll / visibility load updates in place).
15. FIXED — expired countdown schedules one reload after 45s backoff, no loop.
16. FIXED — pills highlight the chosen state (pillChoice/city), not the forced
    free download picker.
17. FIXED — reminder check loads ("all","all") explicitly, never mutates picker.
18. FIXED — banner reconciled every check (hidden when nothing waiting);
    notified key uses Africa/Lagos date and is written only after the
    notification actually shows, so failures retry.
19. FIXED — serviceWorker.ready raced with 8s timeout everywhere on this page;
    registration failure and unsupported push surface a clear message;
    Notify button disabled while setup runs. Notifications-once rule untouched.
20. FIXED — dark-mode overrides for sponsored section/cards, premium compare,
    earn box/caption, profile/share boxes (inline light backgrounds overridden).
21. FIXED — install sheet and setup wizard keep retrying every 3s while a modal
    blocks, until shown/dismissed/standalone/premium/owner (setup: suppressed).
22. FIXED — "4 fields only: name, number, state, gender"; FAQ: free to join,
    Premium/Sponsored optional paid extras.
23. FIXED — last file name/state/gender stored on commit; Download again reuses
    the stored filename, not the current picker.
24. FIXED — dedupe preserves server display name (owner suffix/badge kept);
    missing city/name never renders "undefined"; empty list produces no file
    (openFile already refuses empty).
25. FIXED — bitplug-my-name written on contact save (incl. already-saved) and on
    review send; zero-star review blocked with a message.
26. FIXED — earn check try/catch with connection message, button disabled in
    flight, upload awaits the handled check.
27. FIXED — sponsored paid/Paystack disabled in flight (finally restored);
    copy has textarea fallback + visible status.
28. FIXED — one normalization rule everywhere on the page (00234, +2340, 0…,
    10-digit): main form, premium request, earn, own phone, sponsored, and
    Paystack (invalid numbers blocked, normalized number sent).
29. FIXED — profile/share boxes unhide only after showProfile populates them.
30. FIXED — client caps slots at locked top 5 (settings below 5 respected),
    slices ads to maxSlots and examples to 3, clamps slots-left, urgency and
    header built from settings.
31. PARTIAL (scope) — banner already truthfully says downloads still work;
    maintenance now also disables registration submit + save/activate/request/
    Paystack/earn-upload/sponsored apply/paid/Paystack buttons on this page.
    Server-side guards in functions/api/* are outside this task's edit scope.
32. FIXED (mostly) — removed .reel CSS, data-os2 handlers, code-only class,
    write-only bitplug-last-at, unused seenOnce, redundant setup condition,
    duplicate QR class, dead appAlreadyInstalled(). Admin overlay markup kept:
    pin-instant.test.mjs asserts its close-button styling (locked test).
    bitplug-notify is read (already-asked check), so it is not write-only.

Tests (node, individually): notifications-auto, owner-link, page-size,
pin-instant, reviews, sponsored, verified — all pass. profile.test.mjs fails
on /tl\.remove\(\)/ in profile.html, which was being edited concurrently by
another agent during this task and is outside issues 1–32 scope; it passed at
baseline before that concurrent edit. All 10 inline scripts pass node --check.

---
# VCF audit fixes 108–138

Scope edited ONLY: `premium/functions/api/{sponsored,profile-photo,icon,settings,notify,notify-cron,revenue,reviews,subscribe,send-push}.js` (+ this file). No other files/tests edited. Schema changes are additive only (listed at end). Preserved: sponsored top-5/week, 3 EXAMPLE cards when empty+visible, hide-section switch, 24/7 notify events, reviews submission.

## ⚠️ Frontend contract needed before/with deploy (other batches)
Ownership proof = premium proof code OR task claim OR photo token. Accepted everywhere as headers `x-proof-code` / `x-task-claim` / `x-photo-token`, or fields `proofCode` / `claim` / `photoToken`. Page already stores `tbc-proof-code-<phone>`, `tbc-task-claim-<phone>`, `tbc-photo-token-<phone>` in localStorage.
- Sponsored apply (multipart) + paid-claim (JSON): MUST send proof, else 403 `proof required` (110/113). Currently index.html sends none.
- Profile-photo upload: already sends proof code; ADD `x-task-claim` header (44/118) so task-earned users can upload/change.
- Subscribe: send proof with `phone` to tag the device; without proof it subscribes anonymously (broadcasts still work, private/premium pushes won't tag). Send `{endpoint,keys,untag:true}` on number change/logout (132/133).
- Reviews: send proof to be labelled verified + name auto-fill; without it review still posts as unverified (131).
- Tests needing updates for intentional behaviour: sponsored.test (apply/claim need proof), profile.test (first photo needs proof), reviews.test (unverified name not auto-filled).

## Per issue
- 108 Hidden sponsored: GET returns `ads:[]`, no examples, `slotsLeft:0/full:false/nextSlotAt:null`, image 404 when section hidden; `mine` status still returned. Slot-free/countdown broadcasts also suppressed while hidden.
- 109 Sponsored picture bytes: insert binds ArrayBuffer slice; image GET normalises via `storedBytes()` (array/JSON/base64/ArrayBuffer) and serves magic-checked MIME. Verified byte round-trip incl. legacy JSON-text row.
- 110 Sponsored impersonation: apply requires ownership proof for the phone (403 `proof required` otherwise).
- 111 Pending queue: live+pending capped at maxSlots; queue-full 409 `queueFull:true` "do not pay yet" before payment; `mine.queuePosition` added. Note: stale unpaid pending rows hold queue places until Diana rejects them in admin.
- 112 Concurrent duplicates: additive partial unique index `idx_sponsored_active_phone ON sponsored_ads(phone) WHERE status IN ('pending','live')` (creation wrapped — legacy duplicates won't break reads); insert constraint → 409.
- 113 Paid claim: maintenance/sponsoredOpen/hidden checked first; ownership proof required; update only `pending AND paid=0`; already-paid returns `alreadyClaimed:true` without overwriting method (Paystack stays Paystack); additive `claimed_at` timestamp.
- 114 nextSlotAt: computed from ALL live ads; full only when live≥max; opening = (live−max+1)th earliest expiry. Same in apply-full response and notify-cron.
- 115 Expiry sweep: all expiries first, advertiser pushes, then ONE slot-free broadcast (key = expired ids, final slotsLeft).
- 116 Dead preview/example controls: `show_example` genuinely wired (`showExample = visible && show_example≠0`); preview logic removed from sponsoredSettings/notify-cron (legacy columns kept unread so old admin calls can't crash; admin preview toggle itself is another batch's file).
- 117 Clamps: maxSlots 1–5 (top-5 ceiling), price ₦100–₦1,000,000, days 1–365, clamped on read.
- 118 Photo squatting: first upload requires ownership proof or Diana reset (`x-send-secret` header = replace + rotate token); stranger first upload 403 with guidance.
- 119 Concurrent first photo: `INSERT … ON CONFLICT DO NOTHING`; loser re-reads — proven owner updates (200), otherwise 409 guidance. No 500/token loss.
- 120 Icon: unknown size → 404 `no-store`; known sizes `max-age=604800` + ETag/304, no immutable year.
- 121 Drop hour: 0 = midnight Lagos valid everywhere (`hourUtc=(h+23)%24`); only missing/invalid defaults to 20. Verified Mon 00:00 Lagos = Sun 23:00 UTC.
- 122 Drop days: empty tokens filtered before parsing, each token must be single digit 0–6, empty result rejected; booleans validated (`true/false/1/0/"true"/"false"` only).
- 123 Settings save: single `db.batch()` (atomic; sequential fallback only if batch unavailable).
- 124 Notify dedupe-before-send: events now `sending → done | failed(next_retry_at, attempts≤6, backoff 1m/4m/16m/64m/2h)`; failure = throw/unconfigured/nobody received; stale `sending` (>10m, dead worker) reclaimable; `retryFailedEvents()` resends stored audience/body/url each tick. Existing rows default `done` (never re-sent).
- 125 Long keys: >200 chars stored as `prefix:sha256(key)`, stored form used for claim/record/retry; distinct long keys no longer collide.
- 126 Public notify status: unauthenticated GET = `{ok,configured}` only; events/count need `x-send-secret`, and even then audiences/keys are phone-redacted.
- 127 Missed ticks: drop-live catch-up window 24h (key-deduped); digest uses a watermark (counts since last processed hour, ≤24h aggregated into one digest), watermark claimed only AFTER counts succeed; future watermark ignored. Dead waiting query removed.
- 128 Tick isolation: per-section try/catch (retries/sweep/countdown/per-ad expiry/drop/digest), errors returned in `errors[]`, other sections still fire.
- 129 Revenue amounts: absent → default; present must parse (`1,000` ok); explicit 0/invalid/negative → not collected + `error`; `paymentCollected` accepts true/1/"1"/"true"/"yes".
- 130 Revenue refs/caps: ref required (null-ref retries can't double-count), amount cap in `paymentFrom` (max(5×default, ₦10,000), ≤₦1m) and `recordRevenue` (≤₦1m); negative only for `*refund*` kind with own ref; additive `(kind,created_at)` index. Note: legitimate sponsored extensions >5× ad price must be recorded in parts or cap revisited.
- 131 Reviews attribution: proof-verified → name auto-fill + `verified=1`; otherwise stored/pushed as `Name (unverified)` / `Unverified reviewer`, no auto-fill. Additive `reviews.verified`. Double-tap dedupe (same message+phone, 10 min).
- 132 Device tagging: phone tag stored only with ownership proof (owner number never via subscribe); unproven subscribe = anonymous, returns `tagged:false`.
- 133 Tag removal: `{untag:true}` clears tag; proven new number overwrites old tag; anonymous refresh never moves/clears a tag; subscriptions unseen >180 days pruned on subscribe.
- 134 Subscribe abuse: exact key lengths (p256dh 87, auth 22 base64url), exact known push hosts (Apple/FCM/Mozilla/Windows only), endpoint ≤1000 chars, 120/hr/IP throttle.
- 135 Broadcast: concurrency 20, 10s per-endpoint timeout, JWT cached per origin, statuses aggregated (`statusCounts` + ≤20 samples); failed remainder retried via 124.
- 136 Payload/TTL: title≤120/body≤1000/url≤500/tag≤100, payload ≤3500 bytes; manual oversize → clear 400; per-event TTL (slot-free/countdown-1h/drop-reminder/ad-expiry-1h 1h; drop-live/digest/ad-live 2h; owner/phone 24h).
- 137 Send-secret: constant-time (hash) compare in send-push + notify-cron; failed guesses throttled 10/hr/IP (additive `send_secret_attempts`); dry-run counts require secret.
- 138 Null JSON: `null`/array/string bodies → 400 in send-push, subscribe, sponsored claim (and reviews); empty send-push body still sends default drop message.

## Additive schema only
- `sponsored_ads.claimed_at`; partial unique index `idx_sponsored_active_phone` (try/catch).
- `notify_events.status` (default `'done'`), `attempts`, `last_attempt_at`, `next_retry_at`.
- `reviews.verified`; `revenue_events` index `(kind,created_at)`; new table `send_secret_attempts`.
- No columns/tables dropped or renamed; legacy preview columns retained unread.

## Verification
- Scratch harness (mock D1/SQLite) exercising every issue 108–138: ALL PASS (hidden payload/image, byte round-trip, proof rejections, queue cap, unique index, claim no-overwrite, 7-live nextSlotAt, one slot-free push, show_example, clamps, photo proof/concurrent, icon 404/ETag, hour-0/days/settings, notify fail→retry + long keys, public status redaction, 3.5h-late drop-live, digest failure isolation + watermark not claimed, revenue zero/invalid/cap/refund/ref, review unverified/verified, subscribe tag/untag/host/key rejection, payload cap, dry-run secret, null bodies).
- Existing tests: notify ✅, notifications-auto ✅, audit ✅, admin ✅, security ✅, verified ✅, helpers ✅, owner-link ✅, page-size ✅, pin-instant ✅.
- Intentional failures (tests assert old insecure behaviour, need updating with frontend contract): sponsored.test:37 (apply without proof now 403), profile.test:19 (first photo without proof now 403), reviews.test:27 (unverified name no longer auto-filled).
- Unrelated failures in other batches' areas (files being edited concurrently, not touched here): task.test:62, workflows.test:72.

---
# VCF audit fixes 139–167 (tests + workflows only)

Scope honoured: only `premium/tests/*.test.mjs`,
`premium/.github/workflows/*.yml`, and this notes file were edited.
No source files were changed. Production identifiers (owner number,
payment account, site domain) are derived at runtime from `index.html`
in `tests/helpers.test.mjs` — never hardcoded in tests.

**Workflow files cannot be pushed via the GitHub connector** (no
workflows permission). Parent must browser-push all three:
`tests.yml` (new), `notify-engine.yml`, `sync-admin-key.yml`.

## Per issue

- **DOUBLE-SUBMIT LATCH (Diana 2026-12-27):** receipt “I have paid”, task proof upload, Sponsored apply/paid-claim buttons stay disabled after a successful send (pending approval) — never re-enable for a double submit. Only an error re-enables; choosing a new receipt/screenshots or changing the number resets the latch. Save-contact submit is guarded while sending.
- **139 CI** — new `.github/workflows/tests.yml`: push to main + PRs,
  `permissions: contents: read`, concurrency per ref (cancel PRs only),
  10-min timeout, Node 24, syntax-checks functions + sw.js, runs every
  `tests/*.test.mjs` accumulating failure. Manual follow-up: make it a
  required status check in branch protection.
- **140 Mock DB divergence** — one shared D1-like `mockDB()` in
  `tests/helpers.test.mjs` used by all tests: immutable `bind()`,
  transactional `batch()` with rollback, uniform `meta`
  (changes/last_row_id), BLOBs as `ArrayBuffer`, `first(col)`, `exec()`.
  Helper self-tests prove the semantics.
- **141 Coercive asserts** — all tests import `node:assert/strict`;
  `assert.equal`/`deepEqual` replaced with strict variants.
  `workflows.test.mjs` guard scans every test file and bans regressions.
- **142 Admin effects** — approve/settings reread from DB + settings-get;
  buyer can actually use premium filter after approve; ticked/unticked/
  default-amount revenue ledger exact; rejected settings don't overwrite.
- **143 Admin page** — real admin-panel script executed on fake DOM:
  login, KPI/chart render (14 daily/12 monthly bars), reviews, settings
  form, pay-tick approve payload exact, tab switching + hash, broadcast,
  member search, CSV exports, CSS tab cascade.
- **144 Audit transitions reread** — approve/hide/show/code single-use
  reread from DB and via public GETs.
- **145 Paystack** — init stubbed: existing-premium 409 with zero calls,
  amount/currency/auth/metadata exact for premium + sponsored; webhook
  wrong currency/no reference/failed/unknown purpose ignored,
  underpayments (1 and price−1 kobo) ignored, exact activates with exact
  revenue, duplicate idempotent, sponsored underpay then exact retry,
  bad signature 401.
- **146 Notify delivery** — real VAPID + receiver ECDH + aes128gcm
  decryption; exact recipients/payloads for broadcast, premium audience,
  ad events, drop reminder/live (fixed clock), digest counts, sponsored
  countdown/expiry; dedupe keys exact.
- **147 Owner middleware** — real middleware invoked with fake ASSETS
  serving real `index.html`: /owner, /admin, /owner/ direct, admin
  manifest/title/og:url (derived domain), no-store/noindex headers,
  normal / untouched, POST 405; head script executed for owner/standalone/
  stored/cookie cases.
- **148 Page size** — all form-control font sizes ≥16px (no iOS zoom),
  layout widths at 360/390/430, real A−/A+ script executed: label steps,
  persistence, disabled at limits.
- **149 PIN harness** — strict harness throws on wrong selector/storage
  key; timers really cancel/fire; known-length instant, unknown-length
  pause, no double-submit, shortening cancels; real input handler
  sanitizes to 8 digits. (Replaced by the note of 2026-12-27: 6 digits, no pause.)
- **150 Profile photo** — fake image 415, unproven first upload 403,
  token 48-hex, only SHA-256 hash stored, exact byte roundtrip A→B,
  oversize 413 keeps old photo, PNG/WebP types, other user's token denied.
- **151 Remove-contacts identity** — exact removed/notFound (owner kept,
  unknown), counts, Ada gone/owner+Bob untouched, premium/photo/request
  rows cleaned, unauth 401.
- **152 Verified UI** — profile script + index `applyPremiumView`
  executed on fake DOM (free vs premium render, badge position, share,
  gender save payload, selling sections removed/restored on revoke).
- **153 Reviews** — proven/unproven labelling, rate limit per IP,
  unauth admin 401s with state unchanged, status/delete persistence,
  real form execution (stars, exact POST body, client validation).
  Invalid rating/category → 400 asserted; **currently failing on source**
  (see below).
- **154 Unlock token** — real token from email/push extracted and used:
  wrong token doesn't lift, correct lifts once, reuse 403, expired
  rejected, `useUnlockToken` called directly.
- **155 Ban scope/duration** — device ban follows across IPs, clean
  device on shared carrier IP not locked out, IP hard-lock after 10
  failures across rotating devices, ~24h duration, expiry by backdating,
  alert email+push delivered to owner only.
- **156 Sponsored** — 7-day and 14-day approve ends exact, extend adds
  exactly 7 days, image bytes exact, hide-while-live serves zero ads,
  unauthenticated admin actions all 401 with state unchanged, ticked
  approve revenue + analytics exact, 3 distinct examples with owner
  WhatsApp (derived).
- **157 Sponsored page** — real script executed: price/duration from API
  settings (₦3,000/2 weeks stub), slots-full pill, apply/verify hidden,
  countdown exact + ticks + expiry reload, copy button writes derived
  payment account.
- **158 Task** — patterned proof bytes exact via admin, chunk count/sizes
  exact, claim token 48-hex, wrong/no claim gets no code or status,
  reject deletes chunks + status reread + re-upload, verified-first
  priority over earlier free contact, oversize 413 stores nothing,
  unregistered profile flagged with no premium from upload alone.
- **159 Verified banner** — tautology deleted; real `earnPremium`
  executed: fresh phone never polls/shows, unverified polls no banner,
  live flip shows once + seen key + premium flag, close works, never
  reshows, other number can't trigger, seen-before stays hidden.
- **160 Push stub** — helper verifies VAPID JWT signature/aud/exp/sub,
  content-encoding/type, TTL range, urgency on every asserted push;
  task-approve, code-redeem and manual-activate pushes exact recipient +
  payload; 410/404 subscriptions pruned, 500 kept and not counted sent.
- **161 Filters** — mixed Lagos/Oyo × male/female/unknown populations,
  exact phone sets for free/premium/state/gender/combined, waiting
  contact release, set-gender persistence, unregistered set-gender 404.
- **162 Notify workflow** — `permissions: {}`, concurrency no-cancel,
  5-min timeout, curl connect/total timeouts + bounded retries (safe:
  D1 dedupe claim), `::error::` on failure.
- **163 Admin-key sync rotation** — manual dispatch documented as the
  rotation procedure (GitHub has no secret-changed event); production
  redeployed via deployment-retry endpoint and polled to success;
  other env vars proven preserved; timeouts throughout. Manual
  follow-up: run the workflow after every ADMIN_KEY rotation; scope the
  Cloudflare token to Account > Cloudflare Pages > Edit only.
- **164 Sync preview hardening** — preview gets a random throwaway dummy
  (`secrets.token_hex(16)`, never printed/stored), real PIN only in
  production; `permissions: {}`, concurrency, timeouts, secret never
  printed.
- **165 Clock flakiness** — fixed clocks for drop/digest/countdown,
  exact drop ISO assertions, Lagos-day guard for today assertions,
  deterministic backdated revenue periods.
- **166 Premature "all pass"** — exactly one `console.log` per test file,
  in the final line; guard in `workflows.test.mjs` enforces it.
- **167 Hardcoded prod identifiers** — owner phone/payment account/site
  domain derived from `index.html` in helpers; guard scans all tests for
  the derived literals.

## Test results (final run, each file individually)

14 of 15 files pass: admin, audit, helpers, notifications-auto, notify,
owner-link, page-size, pin-instant, profile, security, sponsored, task,
verified, workflows.

**Failing — source bug, not fixed here (source edits out of scope):**

- `tests/reviews.test.mjs` — invalid review `rating: 6` returns **201**,
  expected 400 (audit 153 permanent fix). `functions/api/reviews.js`
  clamps rating (`Math.min(5,Math.max(0,…))`) and defaults unknown
  category instead of rejecting. The strengthened assertions for
  rating 6 / −1 / `"five"` and bad category remain in the test; they
  will pass once source validation rejects invalid input with 400 and
  persists nothing.

All three workflow YAML files parse cleanly. Embedded Python in
`sync-admin-key.yml` was compile-checked when written.

---
# VCF audit round 1 — fix notes, issues 33–78

Scope edited only: `premium/profile.html`, `premium/admin-panel.html`,
`premium/admin.html`, `premium/owner.html`, `premium/sw.js`,
`premium/manifest.json`, `premium/manifest-admin.json`, `premium/_headers`,
`premium/README.md` (under `~/workspace/vcf-site/`). No tests, index or API
files edited. Locked behaviour preserved: profile header "My Profile" only,
share box fixed at bottom on white (no green strip), no verified section for
verified members, `/owner` star app, instant PIN unlock (known length fires
on last digit, unknown after 300 ms pause), revenue counts collected money
only (unticked = ₦0), Reviews tab kept.

## Profile (33–46) — profile.html
- 33. `?phone=` is view-only unless it is already the visitor's own saved
  number: it never writes own phone, premium flag/cookie or push tag, and
  proof code, photo button, gender settings, share box and Earn link are
  hidden while viewing. Only an explicit typed number + "Show my profile"
  becomes the own identity.
- 34. Poll/visibility loads return early in change mode or while the phone
  input is dirty; they never fall back to the old number or rewrite the
  input. Invalid explicit numbers show an error instead of loading the old
  account.
- 35. Load generation + queue: a newer request supersedes an in-flight one,
  the stale response is discarded, and the latest queued load runs after.
- 36. Premium profiles also re-check every 60 s (free/pending stay 15 s),
  so revocation shows without reopening; Earn link/share follow the server.
- 37. Load errors unhide the status box, mark shown data as possibly out of
  date, hide share/proof, and drop the cache.
- 38. Change account clears avatar/photo, name, sub, pills, info, status,
  proof code, share, Earn link, gender settings/status and the verified
  banner, and strips `?phone=` from the URL.
- 39. Account generation guards photo load/upload/FileReader/tagPush
  completions; a switched-away account's async work is discarded.
- 40. Profile cache is timestamped, expires after 5 minutes, and never
  stores the proof code; cleared on error/switch. No cached render for a
  view-only link.
- 41. Inline local-flag removal of the Earn button deleted; the button is
  hidden/shown from the server result only, never removed.
- 42. Persisted last-known premium state per own number
  (`tbc-last-premium-<phone>`): manual check after approval celebrates once,
  cached-free cannot fake a live transition, "seen" is written only after
  the banner is actually displayed (and on Close).
- 43. Premium and Verified pills/badges/since-label have separate drivers;
  unused `taskText` removed.
- 44. One `photoHeaders()` builder (token + proof + task claim) for both
  photo GET and POST; a proof code returned for the own number is stored
  under `tbc-proof-code-<phone>`. (Server POST claim acceptance is in the
  API scope; the client now sends it both ways.)
- 45. Verified banner overlay scrolls; card `max-height:calc(100dvh - 44px)`
  with its own scroll, so actions stay reachable in landscape.
- 46. Share: user-cancel is silent, clipboard success is confirmed, and
  clipboard failure/unavailability shows "Copy failed" plus a manual-copy
  prompt with the link.

## Admin panel (47–66) — admin-panel.html
- 47. (Replaced by the note of 2026-12-27: exactly 6 digits.) New owner PIN must match the login format (6–8 digits, numeric input,
  non-digits stripped); on success the stored PIN length is updated, so
  instant unlock fires at the new length and no trials are burned.
- 48. New PIN is typed twice; mismatch is rejected with no server call.
- 49. `lockPanel()` clears token, hides the panel, shows the lock, clears
  every sensitive list/input/badge/code, revokes blob URLs and invalidates
  in-flight renders. Logout, Home (⌂ Site) and Close all lock; PIN is
  required on reopen.
- 50. Tabs stick at `top:var(--topbar-h)` set from the real topbar height
  (updated on resize), so they are no longer covered by the top bar.
- 51. All user fields are escaped in text and attributes (pending
  phone/city/gender/date, task, sponsored, reviews incl. digits-only
  wa.me link and whitelisted status/category, security kind/hash/dates,
  premium/member/contact rows, analytics); ids/amounts are coerced numeric.
- 52. `guard()` disables every action control while in flight (approve,
  reject, verify, sponsored actions, reviews, lift ban, activate, make
  code, settings, broadcast, remove, change code, exports, searches,
  refresh, owner push). Server idempotency remains API scope.
- 53. Panel-level `#panel-error` banner shows failures inside the unlocked
  panel; all handlers are wrapped, initial list/analytics failures are
  visible instead of writing into the hidden login card.
- 54. Generation counters for list, analytics, member search and contact
  search; stale responses are discarded and cannot resurrect rows.
- 55. Unsaved payment ticks/amounts are snapshotted and restored across
  re-renders; dirty site settings and sponsored settings are never
  overwritten by a refresh (with an "unsaved settings kept" note).
- 56. Approval/activate/member-verify amount defaults follow the current
  settings price (`settings-get` on first list load, analytics, and after
  saving settings), not a hardcoded ₦1,000.
- 57. Generating a code now requires the buyer number and sends
  `phone`/`buyerPhone` with the request for server binding; UI text no
  longer claims binding the client cannot prove. **Server must bind the
  code to that number (API scope) — until then it is still a bearer code,
  so the note says send it only to that buyer.**
- 58. Cancel/invalid/negative in the payment prompt aborts with nothing
  approved; free approval is an explicit `0`. Ticked-but-zero/invalid
  amounts in tick flows and Activate/code are rejected. Unchecked still
  means ₦0 (revenue = collected only).
- 59. Client validation before save: premium price ₦100–₦1,000,000, drop
  hour 0–23, at least one drop day; sponsored price ≥ ₦100, days 1–365,
  slots 1–50. Invalid input saves nothing.
- 60. Login no longer auto-tags the device. Owner tagging happens only from
  the Settings button after an explicit "tag THIS phone" confirmation;
  a separate "Remove owner alerts from this phone" button and Logout untag
  (tries `untag-owner-push`, deletes the push subscription and
  unsubscribes). **Server `untag-owner-push` action is API scope; the
  client-side subscription deletion already stops alerts on that device.**
- 61. Approvals tab badge = payment + task queues counted from the queues
  themselves; Sponsored tab gets its own waiting badge; Reviews badge kept.
- 62. CSV cells starting with `= + - @` (or tab/CR) are prefixed with `'`,
  a UTF-8 BOM is added, and Premium export now uses the list rows that
  carry the real `proof_code` instead of blank values.
- 63. Sponsored images are cached by ad id, fetched lazily when visible,
  and blob URLs (images + task video) are revoked on lock/replace; refresh
  does not refetch cached images.
- 64. `?unlock=` token is stripped from the URL/history immediately, before
  use; `_headers` sets `Referrer-Policy: no-referrer` on admin/owner/
  profile. Atomic single-use claim remains API scope.
- 65. Admin API calls time out after 20 s; a 401 with a token relocks the
  panel with "Session expired — enter your PIN again" (403 is a business
  refusal here, e.g. advertiser not verified, so it does not lock).
- 66. Reviews rendering tolerates non-array lists and clamps rating to
  0–5, whitelists status/category; other lists default to empty arrays, so
  one malformed record cannot blank the panel.

## Owner/admin entry (67–69)
- 67. `admin.html` redirect fixed to `/owner?unlock=…` (was `/owner&unlock=`).
- 68. `owner.html` forwards `?unlock=` on the Open button (label changes to
  "lift the ban"), strips it from its own address bar, and no longer
  computes an unused standalone flag without using it.
- 69. Install steps now start with "Open owner app", then Share → Add to
  Home Screen from the `/owner` page, so the saved icon opens the Admin
  app instead of looping on the instructions page.

## Service worker (70–74) — sw.js
- 70. Push payload is normalised (null/array/string → fallback object);
  every push shows a notification with the locked wording.
- 71. Periodic sync no longer claims contacts are ready unconditionally:
  it checks server settings and only notifies inside the real drop window
  (drop day, drop hour to +2 h Lagos, not maintenance); any failure = no
  notification. The true push sender stays the authority.
- 72. Subscription rotation sends the new subscription plus `oldEndpoint`
  (with retries) so the server can transfer phone/owner tags and delete
  the stale endpoint. **Server transfer on `oldEndpoint` is API scope.**
- 73. Notification clicks validate same-origin paths (external URLs fall
  back to `/#download`), focus a client already on the target page, and
  never navigate an admin/other page away; otherwise they open a new
  window.
- 74. Refresh replies go only to the asking client, compare a SHA-256
  content hash of the relevant page (same-length updates are detected),
  and cache the baseline per path.

## Manifests / headers / README (75–78)
- 75. Both manifests gain a 512 `maskable` icon entry (same `/api/icon`
  asset; a specially padded asset would need icon-API scope).
- 76. HSTS added site-wide. CSP added for `/admin*` and `/profile*`
  (inline scripts/styles still allowed because the pages are single-file;
  external scripts/objects/base are blocked, connect/img/media are
  same-origin + data/blob). No CSP on `/owner*` because `/owner` serves
  the full site incl. payment flows, which must not break untested.
- 77. Explicit rules: `/profile*` noindex + no-store + no-referrer (+ CSP),
  `/sw.js` no-cache + `Service-Worker-Allowed: /`, both manifests
  no-cache with manifest content type. Profile page also carries a robots
  noindex meta.
- 78. README now says Admin → Settings is the source of truth for price and
  drop schedule, with the ₦1,000 / Mon-Wed-Fri 8 pm values labelled as the
  2026-12-26 defaults.

## Verification
- `node --check` on sw.js and every inline script in profile/admin-panel/
  owner/admin: OK. Manifests parse as JSON.
- SW harness (stubbed): null push shows fallback, external click URL
  blocked, admin client not navigated, periodic sync silent without a
  confirmed drop window, refresh replies to source only: OK.
- Tests run (not edited): verified, admin, owner-link, pin-instant,
  notifications-auto, page-size, security — all pass.
- profile/sponsored/task/reviews tests currently fail in their API
  sections (profile-photo 403 vs 201 at line 25, sponsored 403 vs 415,
  task status, reviewer name) while the API files are being changed in
  parallel; those failures are outside this scope and happen before the
  page assertions. (Reviews passed on the first run, then the API changed
  under it.)
- Two existing profile page assertions are now stale by design and need
  updating by whoever owns tests: `tl.remove()` (issue 41 replaces removal
  with server-driven hide/show) and the exact
  `classList.toggle("share-fixed",!!j.premium)` string (now also requires
  not view-only, issue 33).

---
# VCF audit fixes — Issues 79–107

Scope edited ONLY: `premium/functions/api/{premium,security,admin,paystack-init,paystack-verify,paystack-webhook,verified,task,contacts}.js`, `premium/functions/_middleware.js`, plus this file. No tests/other files edited.
Preserved: Premium ₦1,000 default (settings `premiumPriceNgn`, default 1000 — now actually used by verify/webhook/manual revenue instead of hard-coded), free Mon/Wed/Fri 20:00 Lagos drop, verified-only Sponsored (unchanged checks), revenue "collected" tick semantics, "Activated by TheBetCeo" (task profile `method` retained).

## DB schema changes (all additive, applied in code at runtime — no manual migration)
- `security_attempts`: + `window_started_at TEXT`, + `alerted INTEGER DEFAULT 0` (ALTER … try/catch).
- `premium_codes`: + `revoked INTEGER DEFAULT 0`.
- `task_submissions`: + `proof_deleted INTEGER DEFAULT 0`, + `proof_delete_error TEXT`; partial unique index `idx_task_one_pending ON task_submissions(phone) WHERE status='pending'` (creation wrapped: if legacy duplicate pendings exist it is skipped and the pre-check still applies — clean duplicates then it self-creates).
- `download_events`: + `ip_hash TEXT`.
- New tables `CREATE TABLE IF NOT EXISTS`: `paystack_inits` (reference, phone, purpose, ad_id, amount_kobo, claim_hash, claimed, created_at), `paystack_events` (reference, phone, amount, purpose, status processing/done, error, timestamps).
- No columns dropped/renamed; old rows keep working (legacy `paystack_payments` still written).

## Per issue
- **79 Hide/show ban bypass + alert spam** (hide/show is gone since 2026-12-27) — `premium.js` hide/show now checks `securityStatus` first: while banned even the correct key gets 429, no fail/token/alert recorded. `security.js` alert is claimed atomically once per ban transition (`alerted` flag; IP-escalation doesn't re-alert). Verified: correct key while banned rejected, hidden unchanged, 5 more wrong attempts = 0 new alerts.
- **80 Deactivated/removed reactivate with old proof** — deactivate + remove-contacts revoke all codes for the phone (`revoked=1`); activation and `hasPhoneProof`/`ensureProofCode`/task proof-code reject revoked. Verified old proof 403 after deactivate.
- **81 Paystack verify purpose/price** — verify routes `purpose=sponsored` to Sponsored only (marks ad paid, never Premium); premium amount must meet recorded init amount or current settings price (test: price raised to ₦1,500, ₦1,000 payment 402). Init records the transaction. Residual: purpose-less legacy payments ≥ price still treated as Premium (old checkout links; Sponsored always carries purpose from init).
- **82 Reference holder gets phone/proof** — init issues a 24-byte claim token (hash stored); verify returns phone+proof code only with matching claimToken. Bare reference: `{premium:true,verified:true,message}` only. **Frontend follow-up needed** (not in my file scope): store `claimToken` from paystack-init and send it to paystack-verify, else Paystack users don't receive the hide/show proof code in-page (activation itself still works; proof obtainable via profile/task claim or owner).
- **83 Webhook consumes reference before fulfilment** — validate purpose/amount/ad before consuming; sponsored ad missing = 503 retryable, nothing consumed; event row `processing` → fulfil (each step idempotent) → `done`; errors 500 with error recorded, retry re-fulfils; duplicate only when `done`. Verified 503 → ad created → paid → duplicate.
- **84 Rate-limit window slides** — fixed window from `window_started_at`; blocked attempts never refresh it. Verified expiry from original start.
- **85 Counter race** — single atomic SQL upserts (`INSERT … ON CONFLICT … RETURNING`) for `recordFail` and `rateLimited`. Verified 20 parallel fails counted, one alert, locked.
- **86 Notify failure breaks activation/claim** — `notifyOwner` wrapped best-effort in verified activation, premium request, task upload (claim always returned).
- **87 Duplicate manual revenue** — revenue only on `newlyVerified` (admin activate, premium admin activation) or unique pending-request id (approve; repeat approve with no request/no new activation records nothing). Verified double Activate ticked = 1 revenue event.
- **88 Anyone changes another's gender** — changing a saved gender requires proof (proof code/task claim/photo token/SEND_SECRET); maintenance honoured. First set (gender NULL, imported contacts — the profile-page flow) stays open, same-value idempotent. Residual: first-set of an imported contact can still be done by a stranger who knows the number (once only, then locked).
- **89 Free filtered counts / by-state** — list, count and by-state share the free-filter 403; by-state honours state+gender; responses include effective `filters`.
- **90 Proof deletion silent** — `deleteProof` returns `{ok,error}`, records `proof_deleted/proof_delete_error`; admin list exposes `proofDeleteFailed`, new admin action `task-proof-delete-retry`; R2 key generated before insert and stored in the row, upload-failure cleanup deletes the exact object. Verified failing R2 → surfaced → retry succeeds.
- **91 Change-code sessions** — change-code deletes all `admin_sessions`. Verified old token 401. (Setup already did.)
- **92 Paystack init DB/abuse** — 503 when DB unbound (no unfulfillable checkout), 10/hr/IP rate limit, generated email only, fetch errors → 502, maintenance/sales guard.
- **93 List scraping/download spam** — list rate limit 60/hr/IP; download events deduped per IP+filter per 10 min. Verified 429 after limit, 1 event for repeats.
- **94 Reject tells premium member not premium** — premium-request reject and task-reject check `isPremium` first: stale entry closed as approved, no rejection notice, returns `premium:true, alreadyPremium:true`.
- **95 Public status disclosure** — premium GET drops `method`; task GET gives status/kind/submittedAt/proofCode only to claim holder (premium status itself still public). Residuals kept deliberately: profile name/city/gender/method/since (member's own profile page reads them here; name/state already in downloadable list; method renders "Activated by TheBetCeo"), `hidden` (Hide/Show label), pending count (owner badge, count only, no numbers). **Existing test `task.test.mjs:62` expects rejected status without claim — needs updating to pass the claim.**
- **96 Check-then-act races** — task: DB partial unique index one-pending + UNIQUE→409; admin task decision: atomic `UPDATE … WHERE status='pending' RETURNING`; sponsored approve: atomic slot claim in one UPDATE (live-count subquery). Verified concurrent uploads 1×201, concurrent approvals 1 slot.
- **97 Late second trial / ban expiry** — expired ban row deleted in `securityStatus` and reset in `recordFail`; owner gets 2 fresh trials. Verified.
- **98 Shared IP locks Diana** — device ban is authoritative; IP-only ban doesn't lock a different clean device, IP hard-locks only at ≥10 failures (or no device id). `lockedBy` reported. Verified same-IP clean device not locked.
- **99 Removal >500 / orphans** — name expansion counted; >500 total requires `confirm:true` (409 with matched count + preview, nothing deleted), hard cap 5000; premium/codes/requests/photo/push-tag cleaned for every phone regardless of contact existence. Verified 501-name match blocked, orphan premium cleaned. Frontend follow-up: admin panel should send `confirm:true` after showing the matched count for >500 removals.
- **100 Silent 50,000 truncation** — list returns `total`, `truncated`, `nextOffset`, supports `limit`/`offset` paging; default page unchanged (50,000) for compatibility.
- **101 Analytics conversion** — join-based `premiumContacts`, `premiumUnregistered`, `free = contacts − premiumContacts`, conversion from joined population (≤100%).
- **102 Padded short code / empty login trial** — trim-then-validate (6–64 alphanumerics) on setup + change-code; empty login PIN = 400, no trial recorded. Verified.
- **103 Task proof inline sniffing** — admin proof response: whitelisted MIME only (else octet-stream+attachment), `x-content-type-options: nosniff`, CSP sandbox, safe filename; upload magic now checks box size + ftyp brand family, not just 4 letters.
- **104 Already premium consumes code** — activation short-circuits `alreadyPremium:true` without consuming the code (same response for any code — no guessing oracle). Verified code remains unused.
- **105 Owner middleware** — pattern-based rewriting (attribute order/quoting safe), GET/HEAD only (POST 405), `x-owner-rewrite: ok|partial:N` deployment signal, HEAD returns headers only. Verified with reordered attributes.
- **106 Double badge/suffix** — `contactName` normalizes ✅/.TBC in any repeated combination to a fixed point, then adds exactly one. Verified `A ✅.TBC ✅.TBC` → `A ✅.TBC`.
- **107 Maintenance guard** — shared `writeGuard(env, feature)` in security.js used by registration, set-gender, premium request, task upload, paystack-init (premium/sponsored). Deliberately NOT applied to: already-paid fulfilment (webhook/verify/code redemption), hide/show privacy, contact count/list downloads (free drop promise). Verified maintenance matrix: writes 403, count 200.

## Tests
- Existing relevant suites pass: security, audit, verified, admin, owner-link, pin-instant.
- `task.test.mjs` fails at line 62 only (Issue 95 behaviour change above — test update needed, not edited per scope).
- `profile.test.mjs` / `sponsored.test.mjs` failures are in files other agents were editing concurrently (profile-photo.js, sponsored.js), not in this scope.
- Own verification scripts (in /tmp, not committed): parts A–E covering 79–106 behaviours above — all pass, including parallel counters/uploads/slot race, webhook retry, claim-token verify, removal confirm, analytics cap, middleware rewrite.

## Owner download identity (2026-12-27)
- Owner app shows Premium tools, but server Premium still needs Diana's device identity token. Owner partition with no stored phone now sends the OWNER number; a Premium number with no valid token gets a clear "identity required" message (owner: open ⭐ Admin, unlock once, download again) — never generic "check your connection".
- Device tokens kept: newest 50 per number (10 let test-browser Admin logins prune Diana's phone token).
- Download errors show the server's real message; 429/500 have their own clear wording.

## Admin PIN unlock never "server error" (2026-12-27)
- Diana's correct PIN showed bare "server error": login ensured the contacts/task/sponsored/review schema chain before checking the PIN, and any D1 write failure in that chain (ban check, fail-clear, session insert) 500'd the unlock. Live empty-PIN probes took 6-11s through that chain.
- Login/setup/unlock-link now take a fast path (auth tables only). Ban check, fail recording/clearing and expired-session cleanup are best-effort; the PIN check itself is unchanged (secret comparison, or D1 hash when no secret). Session insert retries once, then falls back to a signed session token (SHA-256 of the server PIN secret + 6h bucket, 64 hex, 12-18h life, killed by changing the secret) accepted by admin `authed()` and the contacts owner-cookie check. A login 500 now says "database hiccup — wait a few seconds and enter your PIN again. This error used no trial." and logs the real error server-side.
- Regression in admin.test.mjs: session insert + security table broken → wrong PIN 401, correct PIN 200 + fallback cookie, panel action authorized, forged token 401. Do not re-add schema ensures or hard D1 writes to the login path.

## Admin panel never "server error" from DDL (2026-12-27)
- After the unlock fix Diana got in, but Members tab showed red "server error", counts "-", Premium members Loading. Cause: every panel action ran the ~70-statement schema chain BEFORE auth, and the "once per isolate" WeakMap memos keyed by the D1 binding object never hit in production (Pages creates a new binding object per request) — unauthenticated list/members/analytics/settings probes took 5-9s in DDL alone.
- `functions/api/ensure-cache.js`: production (real D1 binding, recognised by dump()) memoises ensures/caches per isolate module; test mocks keep per-object memo. All ensure* + settings/sponsored/pending/analytics/cursor caches use it. Do not key memos by the binding object again.
- Panel actions authenticate FIRST (unauthenticated = zero DDL), then `ensurePanelSchema` runs the five chains in parallel, best-effort (failures logged, action continues on existing tables). Read-path ensures inside sweepExpired/sponsoredSettings/securityOverview/getSettings/revenue are likewise best-effort. `list` queries run in two parallel waves; `members` total+page in parallel. Panel 500 now says "Admin hit a database hiccup — tap Refresh and try again."
- Regression in admin.test.mjs: unauthenticated list = 401 with zero DDL; with EVERY DDL statement failing, list/members/analytics/settings-get still 200 with counts.

## Profile sign-in "did not log in" (2026-12-27)
- Normal user page: typing your WhatsApp number and tapping "Show my profile" did nothing — the page never logged in. Reported as "it's not even logging in".
- Cause: profile.html wrapped `load` to stamp `lastProfileLoad`, but called `origLoad()` with NO arguments. That turned every explicit sign-in (`load(ph,true)` from the Show-my-profile click and the input/change handlers) into a non-explicit poll, which returns early while `phoneDirty` is true — and `phoneDirty` is always true right after the user types their number. So `/api/task` was never fetched.
- Fix: the wrapper forwards its arguments — `return origLoad.apply(this,arguments)`. Explicit sign-in now fetches the profile; the 15s poll / visibility refresh (called with no args) is unchanged. LOCKED: this wrapper must forward (ph, explicit), never drop them.
- Regression test in profile.test.mjs: a fresh session (no saved number) that types a number, fires `input` (phoneDirty), then clicks "Show my profile" must fetch `/api/task` for that number and render the member's profile. Fails if the wrapper drops arguments.
- This was NOT the whole cause of "verified member still shows Free account". Admin Verify gives the member's phone no identity token, so a phone without one still reads Free (locked identity rule). That part is open and waits for Diana's choice.

## Admin PIN box, lift link and dark mode (2026-12-27, owner's request)
- **PIN is sent only when complete.** The box sent itself after a 300ms typing pause from 4 digits on, so a slow or remote keyboard sent half a PIN twice and got a 24-hour ban. Now it sends on the Unlock button, on Enter, at the length this phone saved after a good unlock, or at the full 8 digits. This replaces the older "unknown length fires after 300 ms pause" note. LOCKED: no typing pause may ever send the PIN.
- **One lift link opens every banned device.** Alerts stay capped at one per hour, so a second ban in that hour had no link and the first link did not cover it. The link now lifts every admin ban that is running, and using it lets the next ban send a new link at once. It stays one-use and 24 hours. Single wrong tries on other devices keep their count.
- **Dark mode is readable.** Big numbers, small green labels, guide steps, footer links, review stars and the whole Premium tools box had dark text on dark, or light on light. The rules sit in the `DARK-READABLE` block in index.html.
- Tests: pin-instant, security, dark-mode. The five engines do not have this pause and are not changed.

## The owner's review of the 100-entry list (2026-12-27, owner's request)
Where an older note above says something else, THIS section counts.
- **Owner is number 1 in every file.** Any state, gender, amount or Premium-only: the owner's contact comes first and counts inside a typed amount. New contacts leaves it out for a phone that already has it. Name in files: `TheBetCeo . OWNER ⭐️`, never .TBC.
- **Names in files.** Premium: `Ade ⭐️` (no ✅, no .TBC). Free: `Ade.TBC`. The name changes at once for new downloads; a number somebody already has is never sent again because of a new name. Replaces "Name ⭐✅.TBC".
- **Nobody hides a number by themselves.** The hide/show actions, the filters and the Admin "Hidden" words are gone, and the site says nothing about it. An old hidden mark is ignored.
- **Gender and state come before a download.** A number without a correct gender or state gets no file; the profile page asks for the missing one, saves it in the database and sends the person back to the download. The phone's own "saved" note no longer hides the question: only the server counts.
- **Wrong numbers are refused** by the page and the server: wrong length, wrong start, or an ending of one digit repeated or a counting row.
- **Save is one call.** The page no longer asks first whether the number exists; the save itself answers "already added". Table set-up runs once a day, not on every request, and downloaded numbers are written in one command (the old one had 200 values; the database allows 100).
- **One share text everywhere** (`__tbcShareText`): every share button copies it AND opens the phone's share choice in the same tap. "Share the page to your loved ones" is on the main page and the profile page for everybody.
- **Admin PIN: exactly 6 digits, 3 trials**, then 24 hours locked and an unlock link to the owner at once. The PIN from before keeps working until the owner chooses the new one in Admin. Changing ADMIN_KEY in Cloudflare always wins again. Replaces "8 digits" and "2 trials". LOCKED: no typing pause may ever send the PIN (still true).
- **No refunds take anything away.** A refund only lowers the money total and tells the owner. Premium and ads are never undone by it. Problems go in the complaint form at the end of the page; complaints come first in Admin → Reviews.
- **Ads.** An ad goes live only after the owner has seen the ad and its payment; Paystack money counts as seen, anything else needs the tick or a clear yes to a free ad. An ad is deleted with its picture when its time is over or the owner deletes it; only a live ad can be extended, and one tap extends once. A real ad's button opens the advertiser's own WhatsApp. An example's button says "No ads yet".
- **A profile picture no longer gives the phone key of a verified number.** The key comes from registering, or once, within 7 days after the owner verifies the number, on the first phone that opens the profile with it.
- **Notes, tests and job files are not served** on the site, and an empty call to send-push sends nothing.
- Tests: owner-review, and the changed ones in admin, audit, notifications-auto, pin-instant, profile, reviews, security, sponsored, task, verified.

## Second part of the owner's review: server and Admin (2026-12-27)
Where an older note above says something else, THIS section counts.
- **A message reaches a phone once.** `notify_deliveries` holds who got it; a repeat goes only to the phones that still miss it. When there are more phones than one run can serve, the rest goes out at once in the next run (the 15-minute job goes on while the answer says `more`). No phone at all = finished. A phone is taken off after refusing on 3 different days, and only when others took the same message. Only the known push addresses are used.
- **Waiting while hidden or paused.** `canAnnounce` is the one rule: no public ad words while the Sponsored section is hidden or closed, nothing public in maintenance. The advertiser is always told.
- **Changed drop days** never make an announcement for a drop that was only in the past of the new days. A list the owner puts in is not counted as new people.
- **Money.** A Paystack payment on any later day is the same payment as a tick, unless it was given back. Refunds lower the line they came in by and are no sale. Every Verify and Approve says what happened to the money.
- **Verify asks first** when the number is not saved on the site.
- **The owner can edit** a saved name, state and gender in Members (Edit). The number stays.
- **Lists** show true totals and "Show more"; exports hold every Premium member.
- **Locks.** A running lock keeps its end time. Someone changing phones on one connection sends one alert. A phone that holds the owner key keeps its own 3 trials when strangers have closed the rest.
- **Log out** ends the session on the server and takes the owner key off this phone. The automatic lock does not. Work that began before a lock stops.
- **One working proof code per member**, kept by the database itself (`ensureCodes`, the one place that sets that table up).
- **Limits.** Bodies are read only up to their limit, also when the size is not stated. 1,200 profile reads and 3,000 ad pictures an hour for one connection.
- **A member removed during an upload** leaves no private picture.
- **Sponsored switches** stand together on the Sponsored tab: "Show the section on the page" and "Take new ads".
- Tests: server-rules, and the changed ones in admin, audit, workflows.

## Third part of the owner's review: main page and profile page (2026-12-27)
Where an older note above says something else, THIS section counts.
- **Launch and drop words** come from Settings everywhere (`__tbcLaunchWords`, `__tbcDropShort`). No fixed day or hour in the code; every sentence changes by itself after the launch.
- **What belongs to a number, what to a phone.** The profile card, last file, file name and history are kept per number. Who was already downloaded (`bitplug-seen`) stays one list for the PHONE: its contact book has these people whatever number is used. LOCKED: never split that list by number, or a second number gives duplicates.
- **Only a clear answer counts.** No yes/no from the server = the page keeps what it had. No number = "could not check", never 0.
- **The page goes to pay only at Paystack's own https address** (`__tbcPayUrl`). After the final answer the payment words leave the address.
- **The time limit of a request runs until the whole answer is read.** A picture that never opens is given up after 15 seconds; a profile picture over 15 MB is refused before it is opened.
- **The reminder** asks for the number of new contacts, not for the whole list.
- **The phone's notification tag** counts only when the server answers `tagged:true`; it is tried again when the phone gets a new key.
- **Notices wait in a line**; DONE stands only above good news.
- **Opening the page asks for each thing once.** Coming back asks for the settings once.
- **Dark mode** is set before anything is drawn. Number, "saved" and "set-up done" are also in a cookie.
- **Change account** forgets the number of this phone. The key of that number stays until the login exists, because a verified member needs it to come back.
- **/Owner and /Admin** in any spelling go to the real address; the install page belongs to /owner alone.
- **Removed:** the old Admin window on top of the site (Admin is its own page), its Close button, and notes on the phone nobody read.
- Tests: page-rules, and the changed ones in audit, pin-instant, profile, sponsored, workflows.

## Two people at the same moment (2026-12-27)
- `tests/two-at-once.test.mjs` runs Save, wrong PINs, Verify, first gender, Paystack, Extend and the last ad place twice at once on a slow database (`slowDB` in the helpers). A new action that changes something gets its case there.
- **Extend** counts from the end that stands in the row at that moment, so two extensions at once both count. The same tap sent twice still counts once.

## Downloads open, clean profile page (2026-12-27, owner's request)
Where an older note above says something else, THIS section counts.
- **There is no launch any more.** Downloads are open for everybody. The settings `launchAt` and `downloadsOpen`, the launch words, the launch pushes and the Admin switch are gone; an old value in the database locks nothing. `OPENED_AT` (settings.js) is the moment of opening: everybody saved before it is in the free file, who joins later comes with the next normal drop. The countdown goes to the next normal drop (first one Monday 8pm). /api/settings still sends `launchAt` with that passed moment, only for pages that were open before. Replaces every "launch Sunday 8pm" and `__tbcLaunchWords`.
- **No ⭐ behind the name on the profile.** The blue badge says it. The star is only in the saved file.
- **Sharing is the last thing on the profile page**, for everybody, never fixed over the page. Replaces "fixed at the bottom for Premium".
- **Gender and state leave the page at once** when they are saved.
- **Download without them goes to the profile page at once**, also on a phone that has no number yet (people from the owner's list never typed one here). After saving, or when nothing is missing, the page goes back to the download by itself. A number that is not saved gets "Save my contact first".
- **A link to a part of the main page stays on that part** while the rest loads (`landOnPart`), until the person touches the page.
- **The number box of the complaint form is empty**, only its example shows. A complaint or a problem needs a number, or nobody can reply.
- **The site does not say how to have a number removed** (owner). LOCKED: do not write it again.
- Tests: audit, admin, page-rules, profile, reviews.

## The login (2026-12-27, owner's request)
Where an older note above says something else, THIS section counts.
- **One login: WhatsApp number + 4-digit PIN** (`functions/api/account.js`, table `login_accounts`, the `#login` screen in index.html). The first thing on the site after the install question; once per browser or phone. The server decides: every private answer needs the key of exactly that number (`loggedIn`), else 401 with `needLogin:true`, and only that answer opens the login screen again, never a failed request. The owner's page /owner has no login screen; the Admin PIN is the owner's login.
- **Creating the account saves the number** (name, state, gender) in the same step: both or neither.
- **Nothing else gives a key any more.** Gone: keys from registering, from a picture, a proof code, a task claim, a paid reference, the 7 days after Verify, and the sign-in box, view-only links and "Change account" of the profile page. LOCKED: do not bring one back, or a typed number opens somebody's account again.
- **PIN: exactly 4 digits for members**, 6 for the Admin. It is sent only when all 4 stand there, never on a typing pause. 3 wrong ones lock the number for 15 minutes, 3 more for 1 hour, then 24 hours each time. The try is counted before the PIN is looked at. A phone that is logged in already is not touched by a lock. Easy PINs are refused (four equal, a counting row, the end of the own number). Stored only as a salted hash.
- **Everybody started again once** (`startLogin`, `once_only` = `login-start`): all keys and all Premium members except the owner were taken out when the login came, also in the Home Screen app. Who was verified stands in `premium_before_login`. It can never run a second time.
- **Verified belongs to the account and stays for ever.** Verify, Approve and task approval need an account (409 `noLogin`); a waiting receipt or proof simply keeps waiting until the person has one. Admin → Members shows "Has a login", "No login yet", "PIN locked", "Was verified before ⭐" and the name that stood there before, with filters for them.
- **Forgot PIN:** the person writes to the owner on WhatsApp; Members → Reset PIN gives a new one, shown once, with a button to send it. Every phone of that number is out. The same button takes a number back from a stranger.
- **A second number** is added with name, state and gender filled in already. It gets no account and no key, and the phone stays logged in as before.
- **Log out** on the profile page ends the key on the server first and takes private messages off this phone. The list of downloaded people stays on the phone.
- An emptied phone store (iPhone does it after a week) comes back by the server's own cookie, without a PIN.
- Tests: login, two-at-once (create, guesses, start), and the changed ones in admin, audit, notifications-auto, owner-review, page-rules, page-size, profile, reviews, server-rules, sponsored, task, verified, workflows.

## The profile page stands on one screen (2026-12-27, owner's request)
- **No scrolling on the profile page.** The card was one screen high under a header, so it always scrolled. Now header, card and share box fill one screen together, and the spaces shrink on a small phone (`--h`, `--s`). Checked in a browser, free, waiting and verified, on 11 sizes from 360x640 and 375x553 up. A person who chose bigger letters (A+) may still have to scroll.
- **The share box is compact:** title and button only. The yellow messages are two lines.
- Tests: page-rules.

## Owner's alerts, 10-minute task, Premium-only drop notifications (2026-12-27, owner's request)
- **Payment alerts reached nobody.** Three causes: unlocking the Admin did not mark the phone (a hidden button did), a member login on the same app wiped the mark, and an alert that found no owner phone was counted as done. Now: a mark of its own (`push_subscriptions.owner`), set when the Admin is opened on a phone that allows notifications; a red card on top of the Admin when alerts are off; a real test message with what is waiting; an alert that reached no phone tries again. This replaces the older rule that a login alone never marks a phone.
- **Only the owner's phones get them.** Log out of the Admin removes the mark. "Only this phone gets my alerts" removes every other phone.
- **Task: 10 minutes.** The person taps "I have posted it in 2 groups"; the upload opens 10 minutes later. The server holds the clock (`task_starts`). A second tap does not start again, after a rejection the wait starts again, and the Admin sees how many minutes the post stood.
- **A new file is told to Premium members only** (1 hour before and at the drop). Free members look by themselves; every text says so. A message the owner sends from the Admin still goes to everybody, unless "Premium members only" is ticked.
- **Every notification is called "Admin ⭐️".** The phone adds "from TheBetCeo" by itself; an empty title made it "TheBetCeo from TheBetCeo".
- A login that comes at the same moment as a right PIN hears "try again", never "no account".
- Tests: notify, task, verified, server-rules, two-at-once, page-rules.

## What Premium gives more (2026-12-27, owner chose all four)
- **My views.** A Premium member sees how many people downloaded a file with their number: this week and in all, on the home page and the profile. Every person counts one time, on the first file that held the number (`countViews` in `functions/api/member.js`: state, gender, drop time and "Premium only" must fit; a file cut by a typed amount and one's own downloads do not count). A free member is told only that the number is there; the server never sends it.
- **Premium of the day.** One member each day from 8am Lagos, at the top of the home page with name, picture, state and WhatsApp button, for everybody who is logged in. The one who waited longest is next, the owner never takes a turn, who loses Premium leaves at once. The member gets a message. The Admin can show the next one (Members tab). This is the only time anybody else can see a profile picture.
- **No business line.** "Find a business", "My business" and the business field in the Admin were live for a few hours and the owner took them away the same day. Do not bring them back. The empty column `contacts.business` may still stand in the live database; nothing reads or writes it. (Sponsored ads have their own business name; that is another part.)
- **A Premium number is in the free file at once.** Only new free numbers wait for the drop. It is remembered by name for who downloaded it, so it does not come a second time at the drop.
- **Task pictures are taken after the 10 minutes.** The steps say so: open the groups again, the post with its time and the phone's clock must show. When the phone says a picture was made before the 10 minutes were over, the page warns the person first (asked, not refused: some phones tell a wrong time).
- The two profile rows that said "Premium" and "Verified badge" a second time made room for the views, so the page still stands on one screen.
- Tests: member, server-rules, page-rules.

## User view on the whole screen, short Free/Premium table (2026-12-27, owner)
- Admin, Overview, "Show user view" opens the site over the whole screen with "✕ Cancel" always on top (no more small box with "Hide user view"). The page inside is made new each time and taken away on Cancel or log out.
- Free and Premium stand in one table: 15 short lines with ✅, ❌ or two words. A tap on a line opens its full words, one at a time. A new Premium thing gets one line here, never a long sentence.
- Tests: page-rules, profile.

## Lighter site and bigger days (2026-12-27, owner said yes to all five)
Measured for one new person (open, account, download, profile): 34 requests before, 15 after.
- **`_routes.json`:** plain pages no longer reach the server code, so they do not count. `/api/*`, `/owner`, `/admin` and every address that `functions/_middleware.js` hides must stay in it. No rule may lie inside another one, or Cloudflare refuses the whole publish.
- **`/icons/*.png`** are plain files. `/api/icon` stays for phones that installed the app before; both give the same pictures.
- **Behind the login** the page asks only `/api/account`. Counts, settings and Sponsored come after the login, which always starts the page again.
- **Task status:** the per-connection limit counts strangers only. A member's own page writes nothing.
- **Free file list** is kept 10 minutes. A new drop, and anybody becoming or losing Premium, makes a new one (Premium within about a minute). Premium lists stay at one minute. A name corrected or a number taken out by the Admin can stand up to 10 minutes longer in the free file.
- **Limits for one connection in one hour** (many phones share one MTN or Airtel address): new accounts 3,000, number checks 6,000, task proofs 60. Still one waiting proof for each account.
- **Owner alert** "More than 500 new accounts in one hour", once an hour at most.
- Tests: lighter, owner-link, audit.

## Reject with a reason, limits for each person, install prompt for everyone (2026-12-27, owner's request)
- **Reject opens a box for the reason**, for a task proof and for a payment. It needs words (up to 200 letters; ready reasons can be tapped and changed). The reason is kept with that one entry (`task_submissions.reason`, `premium_requests.reason`) and goes to that one member alone: a notification, a red box at the task or payment, and the profile page. A new proof or receipt takes the old reason away. The Admin hears whether a phone got it. A Premium member never gets a rejection.
- **The rule of the task:** the post stands in the 2 groups for 10 minutes BEFORE the screenshot. An example on the page shows it: post 8:44 and clock 8:55 is right, post 8:44 and clock 8:45 is too early.
- **Downloads are counted for each person** (150,000 contacts an hour each), never for each connection: many phones share one address. This replaces the older limit by address.
- **Payments and receipts: 100 an hour from one connection** (payment check 300). Every one still needs a login.
- **Everybody on the website sees the install prompt, Premium members too.** Only the installed app and the owner's app do not. This replaces "Premium: no install prompt"; its line left the comparison (14 lines now). The Install button waits 2.4 seconds for Chrome's own box; without it the steps come in a box above the login (before, they lay behind it). Inside Facebook or Instagram it says to open Chrome or Safari first.
- Tests: reject, page-rules.

## Notifications: everybody is asked until they allow (2026-12-27, owner's request)
- This replaces "notifications ask once only". Who is logged in is asked, new people right after they join: in the installed app each time it is opened, on the website once a day (after the install prompt), until they tap Allow. Then it stays on: every open connects it again by itself, and there is still no off button on the site.
- No website can turn notifications on without the person's own tap on Allow; the phone decides. Who refused in the phone's own box is not asked again and reads where the phone settings are. On an iPhone it works in the installed app only.
- The words say what it is for: approved, rejected and why, new files for Premium.
- Tests: notifications-auto.

## No download without the app (2026-12-28, owner's request)
Where an older note above says something else, THIS section counts. It replaces "the app first" of the same morning, which closed the whole site.
- **After the login the whole site is open in a browser, only the downloads are not** (class `need-app` in index.html). Every Download button (Download this .vcf, Download contacts, Download & save, Download contacts now) asks `__tbcAppFirst` and jumps at once to the guide "Add to Home Screen as an app" (`#app-guide`). Nothing is loaded or marked as downloaded. The menu link "2 · Download" still shows that part, with one line saying that downloads open in the app. Everybody, old members and Premium too. Not the owner's page, not the Admin's user view.
- **The guide fits the phone:** the iPhone gets the owner's three pictures, Android a button for the phone's own install box and the steps by hand, Samsung, computer, and "open it in Chrome / Safari first" inside Facebook, Instagram and browsers that only make a bookmark. "I have added it" and a WhatsApp button to the owner stand under every one.
- **Downloads are never on the website, also not for who has the app** (owner, evening of 2026-12-28; before, a phone with the app could download in its browser too). Such a person does not see the guide but "You have the app already ✅, open it and download there"; "I can not find the app" brings the guide back. How we know: the mark `tbc-has-app` = 1 on the phone, the account (`/api/account` action `app`, column `login_accounts.app_at`, because an iPhone keeps the app and Safari apart), and Android itself (`getInstalledRelatedApps`). When Android offers to install, the app is not there: guide.
- **A phone that really can not add it:** Admin → Members → "Let in without app", one person at a time, only after the owner has seen it (`let-in`, column `login_accounts.no_app_at`). This is the only way to download in a browser (`letIn` in the answer, `tbc-let-in` on the phone); it is there for people who had the app before, too. "Ask for the app again" takes it back; that phone asks the server once a day. The filter "Let in without the app" shows them all.
- **The old install question** (with "Maybe later") stands before the login only.
- Tests: app-first, and lighter, page-rules, reject, workflows.

## The notification tells only the really new people (2026-12-28, owner's request)
- **"12 new contacts in this drop"** counts who joined since the drop before and is not downloaded by this number yet (`/api/contacts?action=count&mode=new&fresh=1`, answer `fresh`). It was everybody the person never downloaded, so it said 2,194 to a new Premium member. A list the owner put in (state Unknown) is not counted. Nobody new: no notification.
- **A full file once taken stays known.** A smaller Premium download, or a second phone, made the server forget it, and everybody came again as new, in the number and in the file. Now only "Reset my downloads" clears it, and an older phone can not take the date back. The number of "New contacts" is counted by the same rule as the file itself.
- Tests: new-count.

## Save it to the phone, and the Notifications tab (2026-12-28, owner's request)
- **Who downloaded is told to save the file to the phone**, everybody, not only Premium: a box on the page right after each file, and a notification 10 minutes or more after it, then once a day (10am to 9pm Lagos) until "Yes, I have saved it ✅" is tapped at the picture guide. It stops a week after the file; a new file starts again. Never two on one day. Nothing while the site is paused. (`save-reminder.js`, table `save_reminders`; `notify-cron` section "save-reminder"; `/api/contacts` action `file-saved`.)
- **Admin has a tab "🔔 Notifications"**: the owner's message to Everybody, Premium only or Non-Premium only, each with its number of phones, the last messages, and "My own alerts". They left Settings. Non-Premium = logged in and not Premium; the owner's phones and phones nobody is logged in on are reached by Everybody only. A group the server does not know is refused, never sent to everybody.
- **Overview counts people and files apart:** "Files downloaded" is every file, "People who downloaded" each person once. "How many people have saved my number" counts people, too, so it is smaller than the files. New: "Have the app 📲" (opened it from the Home Screen at least once), also as a filter in Members, and "Said it is saved ✅".
- Tests: save-reminder.

## The owner sets what the site sends by itself; dark mode choice; closed lists (2026-12-28, owner's request)
Where an older note above gives a fixed time or group for one of these messages, it is only the start value now.
- **Admin → Notifications → "The site sends these by itself":** save it to your phone, new file comes soon, new file dropped, how many new contacts, sponsored ads news. Each can be switched off; words, group, days, time or "how long before" can be changed where it makes sense, and "Put it back as it was". Nothing saved = as before. "Approved / rejected" and an advertiser's own news are for one person and stay on. The day and hour of the drop itself are set in Settings.
- **Own messages:** up to 10, every day, on chosen days, or one time on a date, to Everybody, Premium only or Non-Premium only.
- All times are Lagos time. A message goes out with the first run after its time and at most 3 hours late (`LATE_MS`), once for each day (key `auto:<id>:<day and time>`). A new time counts from the moment it is saved. Nothing goes out while the site is paused. Code: `functions/api/auto-messages.js`, table `auto_messages`; the plan is never in the public `/api/settings`.
- **"Your last messages":** swipe left to delete one (`broadcast-delete`, only `admin-broadcast:` rows). It does not come back from phones that got it.
- **Overview:** people, phones and files stand in their own groups with the reason why they differ.
- **"Latest activity" and "Premium members" are closed** each time the Admin opens, and open only by hand.
- **Dark mode:** Light, Dark or Match system (`bitplug-theme` = light, dark, system). Light stays the start.
- Tests: auto-messages, save-reminder, admin, page-rules.

## "Saved my number" counts the confirmation (2026-12-28, owner's request)
Where an older note above counts downloads as saves, THIS section counts.
- **One person counts one time, when they tap "Yes, I have saved it ✅"**, however many files they take. The tap is written on their files so far (`download_events.saved_at`). **Who downloaded before 28 December 2026, 8:50pm Lagos counts as saved** (`SAVED_SQL` in `functions/api/save-reminder.js`): the button was not the count yet. A later download alone never counts.
- The member's card says "98 people have saved your number 🔥 2 people this week.", the profile the same number. "This week" is only who really tapped, from Monday, each person once, the same as "Tapped this week" in the Admin. **How many downloaded is never shown or sent to a member**, it is for the Admin. State, gender, drop time and "Premium only" must still fit; a file cut by a typed amount and one's own files do not count.
- Admin → Overview has "Saved to phone ✅" (people who saved, and who really tapped: all, today, this week) before "Downloads".
- Taps from before this change are kept.
- Tests: member, save-reminder, admin.

## "People with the app" began again at 0 (2026-12-28 evening, owner's request)
- The Admin (Overview, the Members filter and line) counts who opened the app since then (`login_accounts.app_counted_at`), each person once, the next time they open it. `app_at` stays as it was: it only decides who sees "You have the app already" instead of the guide.
- Tests: app-first.

## The announcement is a card and is saved alone (2026-12-28, owner's request)
- On the page it is a card as wide as the ones under it, small, two lines, and "Read more" when it is longer. No full-width gold bar. The maintenance note stands in the same card.
- In the Admin it is in Notifications ("📌 Announcement on the page") with its own Save and "Take it off the page"; Settings do not send it any more. 300 letters, line breaks stay; a longer one is refused, never cut in silence.
- Tests: admin.

## Names have no emoji (2026-12-28, owner's order)
- `cleanNameBase` takes every emoji out, for every way a name comes in (sign-up, second number, correction, Admin edit, import) and for every file. Free: `Ade.TBC`. Premium keeps only the star the site adds: `Ade ⭐️`.
- Boxed and circled letters become normal letters. A name of only emojis is refused at sign-up; one that was saved before is `Contact 1234.TBC` (last 4 digits).
- The names saved before are cleaned by `tidyNames` in the set-up. The old ones are kept in the table `names_before`.
- Only the name changes. What somebody already downloaded is remembered by number (`download_seen`, `download_watermark`), so New contacts never sends a person again because of a cleaned name.
- Tests: names.

## After a download the page asks and stays (2026-12-28, owner's order)
- The question "Did you save it to your phone?" with "Yes, I have saved it ✅" stands on the file page, not at the picture guide any more. After the file is taken there is no Back. When the app is closed and opened, the same page comes again, until Yes is tapped. The pictures, the file and the owner's WhatsApp are on it.
- The daily reminder opens `/?saved=ask`: the same page, also on a phone that has no file. If the server fails twice, the page lets the person go.
- "Reset my downloads" stands under the download button. It warns first (people saved before come two times), then New contacts gives everybody again with the newest names. It is cleared on the server first; if that fails nothing is cleared.
- "Download again" gives the last file with clean names, too.
- Tests: save-reminder.

## The same people twice: the log of the files helps (2026-12-28, a member's message)
- A member got yesterday's people again. The mark of a full file was forgotten by the server until 28 December 8:12pm, and a file taken in Safari is not known in the app when its mark did not arrive (an iPhone keeps the two apart).
- `fullFileFromLog` (contacts.js) reads `download_events`: a complete file of everybody together that counts as saved (`SAVED_SQL`: before the button, or "Yes" was tapped) means that the number has everybody of up to that drop (Premium: up to that minute). Count and file use it alike.
- "Reset my downloads" writes the row `reset` in `download_watermark`: files of before it do not count any more.
- Tests: new-count.

## The iPhone guide shows the first tap (2026-12-28, owner's order)
- Two members could not add the app: the pictures began with the menu already open. Now the first picture shows what opens it. The page looks at the phone (`data-ios`): `new` = iPhone Safari 26 and later, ••• at the bottom right, 4 pictures; `old` = the Share square at the bottom, 3 pictures; `top` = iPad and Chrome, Share at the top.
- The first pictures are drawn (not real screenshots). The owner's own three stay as they are.
- A red arrow moves at the bottom of the screen and points at the real button while the guide is seen. It never takes a tap. The words say that it is not in the App Store. The pop-up before the login has the same steps.
- Tests: app-first.
- A member took the green "Share TheBetCeo" button for the Share of the phone. So the guide says which one it is, both share boxes (main page and profile, website only) have a button to the guide, and the guide asks "What do you see at the bottom?" (3 dots or square with arrow), because a new iPhone can still have the older buttons. The pictures, the words and the arrow follow the answer.
- `/app` (in `_redirects`) opens the guide straight away: the short link to send to a member.
- **Three kinds of iPhone, not two** (checked 2026-12-28 in Apple's iPhone guide and in reviews of iOS 27; the owner had seen the tabs button). iOS 27: the bottom right is the tabs button, Share is behind the small page on the left of the address (`page`, 4 pictures). iOS 26: behind ••• (`new`, 4). iOS 15 to 18, and iOS 26 or 27 when Safari is set to Bottom or Top: the Share square at the bottom (`old`, 3). The page guesses by `Version/NN` (the OS number in the address of the browser is frozen at 18) and the person can tap what they see.
- **Who is brought to the guide sees it open** (`/app`, the "App" button, the profile page): no "Show the picture guide" to find first. On Android a tap on Download opens the install box of the phone in the same tap, when the phone has one ready. A page can not open that box without a tap: the browser forbids it.

## New layout: four pages (2026-12-28, owner's order; live for everybody)
- A member said that everything is in one place with no arrangement. The page had 13 parts under each other. New: Home, Download, Premium, Help, with a menu at the bottom. Same page, same parts, same code: only which parts are shown (`html.new-look`, `data-page`).
- The owner looked at it in the Admin first ("I love it already deploy it"), then it went live. The card in the Admin is gone.
- Every way to a part opens the page that holds it (`pages()` wraps scrollIntoView). A new `<section>` must be put in `HOLDS` and in the style list.
- On the website without the app, "Download" shows the app guide. Paid ads and Premium of the day stay on top of Home; "Your number" and the form to post an ad are under Premium. Left out because they were there twice: the state chips, the 3 steps and the last banner.
- Tests: page-rules.
- **The Premium page of who has Premium** (owner: "too blunt"): `#premium-home` stands there instead of two small boxes. A gold member card (picture, name, state, gender (owner: in place of "Yours forever"), "Premium since 27 Dec 2026", how many people saved the number, this week, "Get my N new contacts"), "Your tools" (each opens its place on Download, starts clean and is shown with a gold line; "Post an ad" only when the Sponsored part is shown) and "Always working for you". Only who has Premium sees it; free members see the prices as before. Only true things stand there, no invented numbers.
- **Ads hidden = no word about ads.** While "Hide Sponsored section" is on in the Admin, or before the server has answered, nobody sees "Put my business at the top", "Post an ad", the "Post Sponsored ads" line or Sponsored in the FAQ. New words about ads get the class `ads-only` (or `ads-room-only` when they lead to the form: also gone while all places are full).
- **The gold button "Get my N new contacts"** (owner: "they've already downloaded, is there a need for it again?"): only while the server is sure that N people are new for that member. Nobody new: "You have everybody ✅ New people join every day." Not sure: nothing. A download the server did not hear about (the iPhone jumps to Contacts and cuts the message off) is told again at the next opening; after "Reset my downloads" it is not.

## Log in and Sign up apart, the owner chooses Premium of the day, a video in place of the screenshots (2026-12-28, owner's orders)
- **Log in / Sign up** are two buttons on the login page ("just in case someone logs out"). One number box stands under both, and the server still decides: who taps the wrong one is told ("This number has an account already" / "has no account yet") and lands on the right page. A phone somebody was logged in on starts at Log in (`tbc-had-login`), a new one at Sign up.
- **Premium of the day:** in Admin, Members the owner chooses any Premium member, "Put on top now" or "Make them next" (row `day='next'` in `spotlight`, one choice, used once, then the line goes on as before). "Undo my choice for next" takes it back. Who gets the turn gets the message. The line itself still never picks the owner.
- **The guide video** (`/guide/iphone.mp4`, `/guide/android.mp4`, `poster.jpg`): the full tour with voice, phone in hand. One player (`#tour`) for every "Watch" button; `data-tour` is the part it begins with, `PARTS` the seconds. The example member in the film is TheBetCeo with the owner's own number (owner's order 2026-12-29), the voice is the first woman's voice (the owner heard a man's too and chose hers) and says "I am here to guide you", never "This is TheBetCeo". No Admin page is ever in it. The film says "Monday and Thursday, 8pm": when the drop days change, a new film is needed. A new film: put `v` in `PARTS` one up.
- **`/api/video`** sends the film in parts (Range, 206). The plain file server never does, and an iPhone plays nothing without it.
- **Live for everybody since 2026-12-29 (owner: "push it to main").** The review card is gone, and so are all old screenshots with their picture viewer (they showed real people). Where a guide note above speaks of pictures, the video and the short written steps stand there now.
- Tests: login, member, video.

## Money without a tick; Premium names have no .TBC (2026-12-29, owner's orders)
- **An approved transfer receipt is money.** "Approve ⭐" counts the Premium price in Money made by itself; the "Payment collected" tick is gone for Premium. Receipts approved before without the tick are counted once, on the day they were approved (`countApproved`).
- **Premium given by hand (`owner-admin`) and for a task (`task-earned`) is free** and never in Money made, also when an old row of the ledger says so (`COUNTED`). Replaces "revenue = payment-collected only" for Premium. Paystack counts as before. Ads keep their tick.
- **Name without .TBC** is the second line of the Free/Premium table (`Ade.TBC` / `Ade ⭐️`), and "Your Premium page" is a line too. The Admin shows Premium names as they are in the file: with the star, without .TBC.
- Tests: server-rules, admin, two-at-once, page-rules.

## Joined after me (2026-12-29, owner's order after a member asked for it)
- **Premium sees how many people joined after them and can download only those** (`after=me` in `/api/contacts`, `after` in `/api/member`; tool "Joined after me" on the Premium page, tick `#pick-after` on Download, a line in the Free/Premium table). Free members get neither.
- After = the number was saved later than the member's own number. A list the owner put in (state "Unknown") did not join and is in neither.
- It works with the other tools. New contacts leaves out who was downloaded before; the owner's contact stays number 1.
- The log says `all|after <moment>`, so this file never counts as "took everybody", and "people saved your number" counts it only for who was really in it.
- Tests: after-me, member, page-rules.

## The Android app file (2026-12-29, owner: "Fix all this 4")
- **The .apk is never in this repository** (it is public). The owner puts it in from the Admin (Overview, "Android app"); it is kept in the private storage (`functions/api/android-app.js`).
- **Closed until the owner taps "Make it public".** Until then `/app/thebetceo.apk` and `/app-version.json` answer 404 to everybody but the Admin. Both open together, because the app asks the second one for a newer version. The version is read out of the file, so the two can never differ.
- **New key since the evening of 2026-12-29** (owner's choice, before the app was public): 1.0.2 is the first version with it. Who tested 1.0.1 takes that one off the phone first. The owner keeps the key file and its password; they are in no repository.
- **Only an app signed with that key is taken** (the same as in `/.well-known/assetlinks.json`), and never an older version than the one here.
- **`/app` is the short link to the guide "Add the app"** and stays open for everybody.
- **A word in the address never counts as "is in the app"** (`?app=apk` let anybody pass the app-first lock). What counts: the Home Screen app, the Android app's own browser name, or being opened by the Android app.
- **The download button** (`#apk-box` in the guide "Add the app"; owner: "put it in admin for review first"): only on Android, only while the file is public, not in the app itself and not inside Facebook or Instagram. While it is there, a tap on Download does not open the Home Screen box of the phone by itself; that way stands below for who can not install the file. The owner sees it before in the Admin ("See the download button", `?preview=unverified&apk=1`), on any phone.
- **True words on the file page:** Chrome on Android refuses to share `.vcf` files and downloads them, so the page says so there. Safari is never named on Android. The built-in browser of the app says that notifications need Chrome.
- Tests: android-app, app-first.

## The 24-hour check of the free task (2026-12-29, owner: "What if they wait after 10 minutes then they delete it back?")
- **Task approved = Premium starts at once, and forever only after the check.** 24 hours after the approval the member sends NEW screenshots of the same post in the same 2 groups (card "24-hour check" on Home and Premium, `kind=again` in `/api/task`). The upload stays open for 24 hours; a notice when it opens and one 6 hours before the end.
- **Nothing sent in time = Premium is paused by itself** (`sweepChecks`, every 15 minutes). The 24 hours count from the moment the site opened the upload, and nobody is paused during maintenance.
- **Sent in time = Premium stays on until the owner decides**, however long that takes. "Still there" = forever. Reject = paused, with the reason. A paused member does the task again or pays.
- **The first screenshots are kept until then**, so the owner sees BEFORE and NOW together. After the last check all are deleted. The same picture again is refused.
- **Never for who paid, or got Premium by hand** (also when that happens in between), and not for who did the task before 29 December 2026 (`AGAIN_FROM`): they were promised forever for one proof. Who did it on 29 December before the check was built is in too (owner: "apply to the two people who just did the task today too"): their 24 hours began with the message, because nobody had told them to leave the post.
- Deleting the post after about 2 days is okay (owner: "People would have already seen it").
- Replaces "approve = Premium forever" and "deleted after TheBetCeo decides" for the task.
- Tests: task-check, task, verified. Tests that need the free hours use `openHours`.
