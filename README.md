# TheBetCeo 📲 — WhatsApp Contact Gain

- Site: https://thebetceo-vcf-file.pages.dev
- Owner admin app: https://thebetceo-vcf-file.pages.dev/owner
  Install (permanent): delete any old TheBetCeo icon first, open the /owner
  link above in Safari/Chrome, Share → Add to Home Screen. Name must show
  "TheBetCeo ⭐ Admin". It opens /owner directly (⭐ Admin, never Contact
  owner) — do not install from the normal home page.
- WhatsApp Channel: https://whatsapp.com/channel/0029VbEiqzl0bIdfB6yzwA1E

Free: the all-available file at the scheduled drop (New / Download again /
Whole file tabs, so a failed download never loses contacts). Free members
wait for the drop and cannot download a specific state or Male/Female.

Login: a WhatsApp number and a 4-digit PIN, once per browser or phone.
Creating the account also saves the number. A second number can be added
without its own account. Forgotten PIN: Admin → Members → Reset PIN, then
send the new PIN to that number on WhatsApp.

No download without the app: after the login the whole site is open, but in a
browser every Download button jumps to the guide "Add to Home Screen as an
app", with a WhatsApp button to the owner. Who has the app already downloads
in the browser too.

Premium (one-time, forever — no subscription; it belongs to the account):

- Download anytime, without waiting for the drop
- Specific-state downloads and Male / Female gender filters
- Whole-file download anytime
- Premium members are told the moment a new file drops (notifications stay ON)
- Premium members see how many people downloaded their number, take turns as Premium of the day, and are in the free file at once
- Verified ✅ badge after the name (profile card and downloaded vCards),
  with priority/verified listing
- Apply for Sponsored ⭐ (top 5 only) as a verified member

Ways to get Premium (no activation key anywhere): bank transfer +
receipt upload (owner verifies directly in Admin), Paystack (automatic),
or earn it free by task — share the link to at least 2 WhatsApp group
chats, leave it there for 10 minutes, then upload screenshot(s) clearly showing the link in at least 2 groups for owner review (rejected if not clear). Premium
section order: WhatsApp number, bank account, Paystack, then
"I have paid" with the receipt upload. Proof screenshots are private to the owner and are
deleted after approval/rejection. Revenue in Admin → Overview counts
collected money only.

Price and drop schedule are controlled live from Admin → Settings
(Settings is the source of truth). Defaults when first set up
(2026-12-26): Premium ₦1,000 one-time; free drop Mon/Thu 8pm-8am Lagos (Diana 2026-12-28).
If Settings has been changed since, the live site follows Settings,
not these defaults — quote the price/schedule shown on the site.

Downloads have been open for everybody since Sunday 2026-12-27 (owner);
there is no launch time any more, only the normal drops.

To remove a number the member messages the owner; the owner removes it in
Admin → Members.

## Secrets and settings (names only — values are never written anywhere here)

Cloudflare Pages (Settings → Variables and Secrets):

| Name | For what |
|---|---|
| `ADMIN_KEY` | Admin PIN from Cloudflare. A PIN chosen in Admin replaces it until this value changes. |
| `ADMIN_CODE` | Older name of the same PIN, read only when `ADMIN_KEY` is missing. |
| `SEND_SECRET` | Lets the 15-minute job send the notifications. Must equal the GitHub secret `PUSH_SEND_SECRET`. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Push notifications. |
| `PAYSTACK_SECRET_KEY` | Paystack payments. Without it the page offers OPay only. |
| `RESEND_API_KEY` | Sends the unlock link by email when Admin is locked. Without it only the push alert goes out. |
| `ALERT_FROM_EMAIL` | Optional sender of that email. |

Bindings: `DB` (D1), `CONTACTS_R2` and `PROOFS` (R2, both optional).

GitHub (Settings → Secrets and variables → Actions):

| Job | Needs | When it is red |
|---|---|---|
| Tests (`tests.yml`) | nothing | The live site is still updated by Cloudflare. Read the first failing line, fix it, push again. |
| Notify engine (`notify-engine.yml`), every 15 minutes | `PUSH_SEND_SECRET` | 403 = the two secrets are not equal. 5xx = the site had a hiccup; the next run sends what is left. |
| Sync ADMIN_KEY (`sync-admin-key.yml`), by hand | `ADMIN_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | The old PIN still works. Check that the API token may edit Cloudflare Pages, then run it again. |
