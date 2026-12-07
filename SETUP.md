# Setting up Brooke's Jewel Box

The app: https://randynallen-ux.github.io/jewel-box/
Practice copy (saves nothing online): https://randynallen-ux.github.io/jewel-box/?demo

Do steps 1 to 3 the same day. Until both logins exist, anyone who guessed a
username could take it.

## 1. Make Brooke's login (her iPhone)

1. Open the app link in Safari.
2. Tap Share, then Add to Home Screen, then Add. Notifications only work from the Home Screen app.
3. Open Jewel Box from the Home Screen.
4. Username: `brooke`. Pick a password with her (8 or more characters).
5. Tap **First time? Create my login**.
6. Settings, then **Turn on notifications**, then Allow.

## 2. Make your login (your Android phone)

1. Open the app link in Chrome.
2. Chrome menu, then **Add to Home screen** (or **Install app**). This is what puts Jewel Box in the Share menu.
3. Open it, username `randy`, your own password, **First time? Create my login**.

## 3. Close the front door (Supabase dashboard)

Project "Brooke's Jewel Box", in the Niffin Library organization.

1. Authentication, then Sign In / Providers.
2. Turn off **Allow new users to sign up**, then Save.

The app makes logins through its own server function, which still works with
this off. Only the two usernames on the invite list can ever get a login.

## Day to day

- **Suggest something:** in any store app or Chrome, tap Share, then Jewel Box.
  The name and link fill in, and the app tries to read the store's description.
  Add a note and tap Send to Brooke. She gets a notification.
- **Brooke forgot her password:** your Settings, then **Set Brooke's password**.
  Usernames have no email, so there's no reset email.
- **Practice:** the `?demo` link is a full copy with sample jewelry. Settings
  there can switch between her view and yours, and start it over.

## If something stops working

- **"Can't reach its server":** the free Supabase project may be paused. A
  GitHub Action pings it twice a week to prevent that, and GitHub emails you if
  a ping fails. In the Supabase dashboard, open the project and tap Restore.
- **No notifications on her iPhone:** she must open the app from the Home
  Screen icon, not Safari. Then Settings in the app shows whether they're on.
  If they were turned off, it's iPhone Settings, Notifications, Jewel Box.
