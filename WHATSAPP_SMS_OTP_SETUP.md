# WhatsApp + SMS OTP — Setup Guide

Ye guide batati hai k **apne backend se OTP** (WhatsApp pehle, SMS fallback) kaise on
karna hai. Sab kuch **env vars** se control hota hai — koi code change ya nayi app build nahi.

> **Abhi ki haalat (Dec 2026):** service poori tarah lagi hui hai lekin **soyi hui** hai —
> `OTP_BYPASS_ENABLED=true` hai, is liye koi asli code nahi jata aur fixed code chalta hai.
> Jis din aap section 8 ki checklist poori karenge, website + dono apps + admin panel
> usi waqt asli WhatsApp code par aa jayenge.

---

## 1. OTP kaise kaam karta hai (3 modes)

`/api/auth/send-otp` teen modes support karta hai:

| Mode | Env | Kya hota hai |
|------|-----|--------------|
| `bypass` | `OTP_BYPASS_ENABLED=true` | Fixed code (123789), koi message nahi. **Abhi prod isi per hai.** |
| `backend` | `OTP_PROVIDER=backend` | Backend khud code banata + bhejta hai: **WhatsApp → SMS fallback** |
| `firebase` | (kuch set na ho) | Purana Firebase Phone Auth (sirf website; apps isay support nahi kartin) |

Bypass sab per bhaari hai — jab tak `OTP_BYPASS_ENABLED=true` hai, backend mode ignore hoga.

## 1b. Kahan kahan lagta hai (sab jagah aik hi service)

| Jagah | OTP ka istemal | Bypass mein | WhatsApp on hone par |
|-------|----------------|-------------|----------------------|
| **Website** | sign-up, login (bina PIN), PIN reset, checkout | fixed code | WhatsApp code, "SMS se bhejein" ka button |
| **Customer app** | wohi (sign-up, login, PIN reset, checkout) | fixed code | WhatsApp code; app server ke jawab se khud mode badal leti hai |
| **Admin panel** | login ka doosra qadam (2-step) | fixed code | admin ke phone par WhatsApp code |
| **Rider app** | "Forgot password?" — code se naya password | **band** (link dikhta hi nahi) | link nazar aata hai, WhatsApp code se password reset |

Rider ka password reset bypass mein jaan boojh kar band hai: fixed code sab ko maloom hota hai,
us se koi bhi kisi rider ka account le sakta tha.

**Purani installed apps:** customer app aur rider app dono server se poochti hain ke code kaise
chal raha hai. Is liye switch ke din **nayi build ki zaroorat nahi** (Dec 2026 ya baad ki build ho).

---

## 2. Database

Migrations khud chal jati hain (Render build ke sath): `47-otp-codes.sql`, `77` (lockouts).
Kuch haath se karne ki zaroorat nahi.

---

## 3. WhatsApp Cloud API (pehli tarjeeh — sabse sasta)

### 3a. Meta setup (aik dafa ka process)
1. [Meta Business Manager](https://business.facebook.com) per business banayein →
   **business verification** karwayein (documents lagenge, 1–3 din).
2. **WhatsApp Business Platform** app banayein (developers.facebook.com).
3. Aik phone number add karein (jo WhatsApp per pehle se use na ho raha ho).
4. Direct Meta Cloud API use karein to **koi beech ka commission nahi**. Agar
   asaan chahiye to Pakistani BSP (jaise **Eocean**) k zariye bhi le sakte hain.

### 3b. Authentication template banayein
- Meta Business Manager → WhatsApp → **Message Templates** → New.
- Category: **Authentication** (ye zaroori hai — isi men one-tap autofill button milta hai).
- Body men aik `{{1}}` variable (code).
- Button: **Copy code** / **One-tap** — yehi Android per auto-fill karata hai.
- Template ka naam yaad rakhein (default hum `otp_code` maante hain).

### 3c. Env vars (Render backend)
```
OTP_PROVIDER=backend
WHATSAPP_ACCESS_TOKEN=<permanent system-user token>
WHATSAPP_PHONE_NUMBER_ID=<Cloud API number id>
WHATSAPP_OTP_TEMPLATE=otp_code        # jo naam aapne rakha
WHATSAPP_OTP_LANGUAGE=en              # template ki language
WHATSAPP_API_VERSION=v21.0
# WHATSAPP_API_BASE_URL=              # sirf tab jab BSP apna address de (https zaroori)
```

> **Token tip:** temporary token 24 ghante men expire ho jata hai. System User se
> **permanent token** banayein (Business Settings → System Users).

> **Pehle se daal dena mehfooz hai:** ye sab values bypass on hote hue bhi Render men daal dein —
> kuch nahi badlega. Server start par log men likhega:
> `OTP_PROVIDER=backend is set but OTP bypass is still on — no real code is sent yet (WhatsApp ready, …)`.
> Is se pata chal jata hai ke values theek pohanch gayi hain.

---

## 4. Branded SMS fallback (jinke pass WhatsApp na ho)

### 4a. PTA mask (sender name)
- Local gateway (SendPK / Veevotech) se **PTA-approved mask** register karwayein
  (jaise "FreshBazar") — gateway khud karwa deta hai, ~PKR 5,000/saal.

### 4b. Env vars — SendPK
```
SMS_PROVIDER=sendpk
SMS_USERNAME=<sendpk username>
SMS_PASSWORD=<sendpk password>
SMS_SENDER_ID=FreshBazar          # PTA mask
SMS_BRAND_NAME=Fresh Bazar        # SMS text me dikhega
SMS_APP_HASH=<11-char app hash>   # neeche section 5 (Android zero-tap ke liye)
SMS_SUCCESS_MATCH=OK              # SendPK success par 'OK' jaisa return karta hai
```

### 4b (alt). Env vars — Veevotech
```
SMS_PROVIDER=veevotech
SMS_API_KEY=<veevotech hash/api key>
SMS_SENDER_ID=FreshBazar
SMS_BRAND_NAME=Fresh Bazar
SMS_APP_HASH=<11-char app hash>
```

### 4b (alt). Koi aur gateway — custom URL template
```
SMS_PROVIDER=custom
SMS_API_URL=https://gateway.example/send?to={phone}&text={message}
```
`{phone}` aur `{message}` khud replace ho jate hain.

> Agar WhatsApp env vars set na hon aur sirf SMS ho — to sab OTP SMS se jayenge.
> Dono set hon — WhatsApp pehle, fail hone par SMS.

---

## 5. Android zero-tap ke liye APP HASH (`SMS_APP_HASH`)

Google SMS Retriever ko SMS ke aakhir me app ka **11-character hash** chahiye hota
hai — tab hi app khud SMS parh kar OTP bhar deti hai (user ko kuch nahi karna parta).

- Hash **har signing key** ka alag hota hai (debug build, EAS build, Play Store).
- Play Store par publish hone ke baad **Play App Signing** ka hash lagta hai.
- Nikalne ka tareeqa: `react-native-otp-verify` ka `getHash()` method aik dafa app
  me call karke console me print karwa lein, ya AppSignatureHelper (Google) use karein.
- Ye value `SMS_APP_HASH` me daal dein. Ghalat/khali hone par sirf zero-tap band
  hoga — SMS phir bhi aata hai, user manually type kar sakta hai (koi crash nahi).

---

## 6. Apps ki build

APK / AAB Expo (EAS) se banti hai, account `freshbazar`:
```
cd customer-app   (ya rider-app)
eas build -p android --profile apk          # phone par test ke liye APK
eas build -p android --profile production   # Play Store ke liye AAB
```
iPhone par SMS khud nahi parha jata (Apple allow nahi karta) — wahan keyboard
suggestion + OTP autofill khud kaam karta hai.

---

## 7. Rate limiting (SMS pumping se bachao) — pehle se on

Backend OTP mode me ye limits khud lagti hain (env se tune ho sakti hain):

| Env | Default | Matlab |
|-----|---------|--------|
| `OTP_RESEND_COOLDOWN_SECONDS` | 45 | Do sends ke beech kam se kam gap |
| `OTP_MAX_SENDS_PER_PHONE_HOUR` | 5 | Aik number ko ghante me max codes |
| `OTP_MAX_SENDS_PER_IP_HOUR` | 60 | Aik IP se ghante me max codes |
| `OTP_TTL_SECONDS` | 300 | Code kitni der valid rahe |
| `OTP_MAX_ATTEMPTS` | 5 | Aik code par ghalat tries |

Failed delivery quota/cooldown **kharaab nahi** karti (code sirf successful send par
save hota hai). Rider ka password reset bhi inhi limits ke neeche hai.

---

## 8. Switch-over checklist (jis din asli OTP on karna ho)

1. [ ] WhatsApp template approve karwayein (category: Authentication)
2. [ ] SMS mask (PTA) register karwayein (fallback — na ho to sirf WhatsApp chalega)
3. [ ] Render backend me env vars daalein (`OTP_PROVIDER=backend` + WhatsApp / SMS) — bypass abhi on rahe
4. [ ] Render log me dekhein: `… no real code is sent yet (WhatsApp ready, …)`
5. [ ] **`OTP_BYPASS_ENABLED=false`** karein → deploy
6. [ ] Vercel (website) me `NEXT_PUBLIC_OTP_BYPASS` hata dein / `false` karein
7. [ ] Test: website par naye number se sign-up (WhatsApp par code aaya?), customer app se login,
       admin panel login (doosra qadam), rider app me "Forgot password?" ka link nazar aaya?
8. [ ] `SMS_APP_HASH` nikaal kar set karein (Play Store wali signing key ka) — sirf SMS zero-tap ke liye

**Ghalat config par server khud rukta hai:** agar bypass off ho, `OTP_PROVIDER=backend` ho aur
na WhatsApp na SMS configured ho to production start hi nahi hota (log me wajah likhi hoti hai) —
taake aisa na ho ke koi customer sign-up hi na kar sake.

**Wapsi (rollback):** `OTP_BYPASS_ENABLED=true` wapas kar dein — sab kuch pehle jaisa.
