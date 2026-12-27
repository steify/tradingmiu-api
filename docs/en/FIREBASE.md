# Android push (Firebase Cloud Messaging)

## In the Firebase console (once)
1. https://console.firebase.google.com → **Add project** (Google Analytics can stay off).
2. **Add app › Android** with the app package name (`com.miu.tradingmiu` in the official build). SHA-1 is not needed for push.
3. Download **`google-services.json`** and skip the SDK steps (the app is ready).
   - This file identifies the app (it is not a server secret). Keep it as a GitHub Actions secret of the app repository
     (`GOOGLE_SERVICES_JSON`) so it stays out of the code; every APK built after that has push turned on.
4. **Project settings › Service accounts › Generate new private key** → downloads a JSON.
   - **This one is a secret**: it lives only on the server (never in GitHub or in messages). In `.env`:
     `FIREBASE_SERVICE_ACCOUNT=$(base64 -w0 file.json)`.
5. **Cloud Messaging API (V1)** must be enabled (it is, on new projects).

## How it works
- The Android app (signed in) gets its Firebase token and registers it with `POST /api/push/devices`.
- When a cloud alert fires, the server sends it to Telegram (if linked) **and** by push to the account's devices.
- Invalid tokens (app uninstalled) are removed automatically. Up to 10 devices per account.
- In the app: Alert notifications › "Phone notification (push)". Android 13+ asks for notification permission.
