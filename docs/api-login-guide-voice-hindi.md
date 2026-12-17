# API login guide: Hindi voice (ElevenLabs), one clip per picture

The guide in the app and on the website shows 8 pictures (frame-0 … frame-7). Make **one audio clip per picture**, so the voice always matches the picture on screen: when the user taps back, next or a step, that picture's clip plays.

## ElevenLabs settings

- **Model:** Eleven v3 (or v4). Older models read the tags out loud.
- **Voice:** a calm Indian Hindi voice from the Voice Library. Use the **same voice for all 8 clips**.
- **Stability:** Natural. Creative is more expressive but sometimes adds sounds.
- **Text:** paste the text inside each box as it is. The `[...]` tags are not spoken: they set the tone and pauses.
- **Download:** MP3. Name the files `frame-0.mp3` … `frame-7.mp3` (the clip number is the picture number).
- First make clip 2 and listen to it. If "For GSP" and "For API" are clear, make the rest.

---

## Clip 0 → frame-0 ("Hello Boss!")
Picture: "Hello Boss!", About 5 minutes, "It is not your normal portal login".

```
[warmly] नमस्ते बॉस! E-Way Easy से e-way bill बनाने के लिए, बस एक बार API login बनाना होता है। [short pause] [serious] ध्यान रखिए, यह आपका normal portal login नहीं है। यह अलग API username और password है, जो portal पर Registration, फिर For GSP में बनता है। [short pause] [cheerfully] सिर्फ़ पाँच मिनट लगेंगे। चलिए, शुरू करते हैं।
```

## Clip 1 → frame-1 (Step 1: portal login)
Picture: E-Waybill System login. ① Username & Password, ② Captcha, ③ Login.

```
Step 1. [calm] e-way bill portal खोलिए: ई-वे-बिल-जी-एस-टी डॉट जी-ओ-वी डॉट इन। [short pause] अपना normal username और password डालिए, captcha भरिए, और Login दबाइए।
```

## Clip 2 → frame-2 (Step 2: Registration → For GSP)
Picture: left menu. ① Registration, ② For GSP. **"For API" is right below "For GSP"**: this is where users go wrong.

```
Step 2. बाईं तरफ़ के menu में Registration दबाइए। [short pause] नीचे चार options खुलेंगे। [serious] इनमें से सिर्फ़ For GSP दबाइए। [pause] For API मत दबाइए, वह E-Way Easy के लिए नहीं है। For API ठीक नीचे है, इसलिए ध्यान से: For GSP।
```

## Clip 3 → frame-3 (Step 3: OTP)
Picture: "Register your GST Suvidha Provider", ① Send OTP.

```
Step 3. [calm] Send OTP दबाइए। [short pause] आपके GST में registered mobile पर OTP आएगा। वह OTP डालिए।
```

## Clip 4 → frame-4 (Step 4: choose our GSP)
Picture: ① Add/New, ② GSP (next to ERP), ③ "Chartered Information Systems Private Limited" in the list.

```
Step 4. ऊपर Add/New चुनिए। [short pause] फिर Registration Through में GSP चुनिए, ERP नहीं। [short pause] अब GSP Name की list खोलिए, और यह नाम चुनिए: Chartered Information Systems Private Limited. [pause] एक बार फिर: Chartered Information Systems Private Limited.
```

## Clip 5 → frame-5 (Step 5: API username & password)
Picture: ① Suffix id (3 Char.) boxes, ② Password boxes.

```
Step 5. [serious] यह सबसे ज़रूरी step है। [short pause] User Name में grey हिस्सा पहले से भरा होता है। उसके आगे, Suffix id वाले box में, कोई भी तीन अक्षर लिखिए, जैसे X Y Z। नीचे वाले box में भी वही तीन अक्षर। [pause] फिर नया password बनाइए: पंद्रह अक्षर तक, सिर्फ़ letters और numbers। दोनों password boxes में वही password डालिए।
```

## Clip 6 → frame-6 (Step 6: Add)
Picture: ① Add.

```
Step 6. Add दबाइए। [short pause] [cheerfully] Portal बताएगा कि GSP register हो गया। [pause] [serious] अब API username और password कागज़ पर लिख लीजिए। Username में grey हिस्सा भी लिखिए, और उसके आगे आपके तीन अक्षर।
```

## Clip 7 → frame-7 ("All set, Boss!")
Picture: "All set, Boss!", enter it in E-Way Easy, example ABC@2020_API_XYZ.

```
[excited] बस, हो गया बॉस! [short pause] [warmly] अब E-Way Easy में वापस आइए। API username में पूरा username डालिए। उसके बीच में अंडरस्कोर, ए-पी-आई, अंडरस्कोर ज़रूर होगा। [short pause] फिर API password डालिए, और Save दबाइए। हम portal से check करके आपको बता देंगे।
```

---

Total: about 1½ to 2 minutes. Each picture stays on screen until its clip ends, then the next one comes.
