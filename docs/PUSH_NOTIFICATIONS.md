# Phone notifications (push)

A message reaches a closed app only when all of these are true:

| # | What | Where | Who |
|---|---|---|---|
| 1 | The Firebase file `google-services.json` was in the app build | `customer-app/` and `rider-app/` | owner, once |
| 2 | Expo holds the Firebase key it sends with (FCM V1) | expo.dev, for each app | owner, once |
| 3 | The customer allowed notifications on the phone | asked after sign-in | customer |
| 4 | The phone's address is saved on the server | `users.device_tokens` | automatic |
| 5 | "Order Notifications" is on for the account | app → Profile → Settings | customer |

1 and 2 cannot be done in code: they belong to the owner's Google and Expo
accounts. Without them messages show only inside the app (the bell).

## One-time setup

One Firebase project serves both apps.

1. **console.firebase.google.com** → create (or open) the Fresh Bazar project.
2. Add an **Android app** with package name `com.freshbazar.customer`, download
   its `google-services.json` and put it in `customer-app/`.
3. Add a second Android app, `com.freshbazar.rider`, download **its**
   `google-services.json` and put it in `rider-app/`. (A file downloaded after
   both apps exist lists both and works for either.)
4. Firebase → Project settings → **Service accounts** → *Generate new private
   key*. This file is a secret: it goes to Expo only, never into the repository,
   a chat or an e-mail.
5. **expo.dev** → project → *Credentials* → Android → the package name →
   *FCM V1 service account key* → upload that file. Do it for the customer app
   and for the rider app. (Same thing from a terminal: `eas credentials`.)
6. Build and install a **new** app. The apps already on phones were built without
   the file and cannot get messages; no server change can fix those.

`google-services.json` is in `.gitignore`. `.easignore` lets EAS upload it from
the computer that starts the build. If builds start from GitHub instead, save the
file in EAS as a *file* environment variable called `GOOGLE_SERVICES_JSON`
(`customer-app/app.config.ts` reads it).

iPhone needs none of this: it needs an Apple push key, which EAS makes when the
owner signs in to Apple during the first iOS build.

## Check on a phone

Push does not work in Expo Go. A real phone is best; an Android virtual phone
works when its system image is a **Google Play** one and a Google account is
signed in on it. On the phone:

1. Install the new build, sign in, allow notifications.
2. Profile → Settings must **not** show "Phone notifications are off". If it
   does, the line says why: blocked on the phone, not connected yet, or a build
   without the Firebase file.
3. Close the app completely. In the admin panel confirm that customer's order.
4. The message arrives with sound; a tap opens that order.

## When messages stop

- The backend log and Sentry say **"Phone notifications are not being
  delivered (InvalidCredentials)"** → step 5 is missing or the key was deleted.
  **MismatchSenderId** → the app was built with another Firebase project's file.
- One customer only → their phone settings, their "Order Notifications" switch,
  or battery saving that stops the app (common on Xiaomi, Oppo, Vivo).

## In the code

- Customer app: `src/services/notification.service.ts` (channel, permission,
  address, taps), `src/lib/pushRegistration.ts` (when, retries, reason),
  `src/lib/openNotification.ts` (which page a message opens).
- Backend: `utils/customerNotify.ts` (what customers are told),
  `utils/riderTaskEvents.ts` (riders), `utils/expoPush.ts` (sending).
- Android channel `default` is named in three places that must match:
  `notification.service.ts`, `customer-app/app.json`, `customerNotify.ts`.
