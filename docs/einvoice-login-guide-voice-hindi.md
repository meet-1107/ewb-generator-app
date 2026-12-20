# E-invoice API login guide: Hindi voice (ElevenLabs), one clip per picture

Steps and pictures follow the GSP's PDF "Registration on eInvoice Portal" (12 steps, einvoice1.gst.gov.in →
API Registration → User Credentials → Create API User → Through GSP). The guide will show 11 pictures
(0 … 10). Make **one audio clip per picture**, so the voice always matches the picture on screen.

## ElevenLabs settings

- **Model:** Eleven v3 (or v4). Older models read the tags out loud.
- **Voice:** the **same voice as the e-way bill guide** (assets/audio/ewb-guide), so both guides sound alike.
- **Stability:** Natural.
- **Text:** paste the text inside each box as it is. The `[...]` tags are not spoken: they set the tone and pauses.
- **Download:** MP3. Name the files `einvoice-0.mp3` … `einvoice-10.mp3` (the clip number is the picture number).
- First make clip 1 and listen to it. If the portal address sounds clear, make the rest.

---

## Clip 0 → intro ("Hello Boss!")
Picture: "Hello Boss!", about 5 minutes, "not your normal portal password". Says first that a working e-way bill
API login made for our GSP is used for e-invoices too, so most users skip these steps.

```
[warmly] नमस्ते बॉस! E-Way Easy से e-invoice बनाने के लिए API login चाहिए। [short pause] अगर आपने इस GSTIN का e-way bill API login हमारे GSP के लिए पहले से बनाया है, तो e-invoice में भी वही चलता है, और ये steps करने की ज़रूरत नहीं। [short pause] ये steps तभी कीजिए, जब app बताए कि e-invoice portal ने वो login नहीं माना। [short pause] [serious] ध्यान रखिए, यह आपका normal portal password नहीं है। यह e-invoice portal पर, API Registration में बनता है। [short pause] [cheerfully] सिर्फ़ पाँच मिनट लगेंगे। चलिए, शुरू करते हैं।
```

## Clip 1 → PDF step 1 (portal home page)
Picture: e-Invoice System home page, Login at the top right.

```
Step 1. [calm] e-invoice portal खोलिए: ई-इनवॉइस वन डॉट जी-एस-टी डॉट जी-ओ-वी डॉट इन। [short pause] ऊपर दाईं तरफ़ Login दबाइए।
```

## Clip 2 → PDF step 2 (login box)
Picture: "E-Invoice System Login": User name, Password, captcha, Login.

```
Step 2. अपना e-invoice portal का username और password डालिए। [short pause] जो username-password आप e-way bill portal पर डालते हैं, वही यहाँ भी चलता है। [short pause] फिर captcha भरिए, और Login दबाइए।
```

## Clip 3 → PDF steps 3–4 (dashboard, API Registration)
Picture: Dash Board; left menu, API Registration opened.

```
Step 3. [calm] Login के बाद Dash Board खुलेगा। [short pause] बाईं तरफ़ के menu में API Registration दबाइए।
```

## Clip 4 → PDF steps 5–6 (User Credentials → Create API User)
Picture: under API Registration: User Credentials, then Create API User.

```
Step 4. API Registration के नीचे User Credentials दबाइए। [short pause] फिर Create API User दबाइए।
```

## Clip 5 → PDF steps 7–8 (OTP)
Picture: "OTP has been sent to your Register mobile no", the OTP box, Verify OTP.

```
Step 5. [calm] आपके registered mobile पर OTP आएगा। [short pause] Popup में OK दबाइए, OTP डालिए, और Verify OTP दबाइए।
```

## Clip 6 → PDF step 9 (Through GSP)
Picture: "API Registration Through GSP": Directly / Through GSP.

```
Step 6. [serious] अब पूछेगा: Directly या Through GSP। [short pause] Through GSP चुनिए। [pause] Directly मत चुनिए।
```

## Clip 7 → PDF step 10 (choose our GSP)
Picture: Select your GSP list, Chartered Information Systems Private Limited marked.

```
Step 7. Select your GSP की list खोलिए, और यह नाम चुनिए: Chartered Information Systems Private Limited. [pause] एक बार फिर: Chartered Information Systems Private Limited.
```

## Clip 8 → PDF step 11 (API username and password)
Picture: Username, Password, Re-enter Password, Submit.

```
Step 8. [serious] यह सबसे ज़रूरी step है। [short pause] Username में अपनी पसंद का नया username लिखिए। [short pause] फिर नया password बनाइए, सिर्फ़ अक्षर और अंक, कोई symbol नहीं। Re-enter Password में वही password दोबारा डालिए। [pause] दोनों को कागज़ पर लिख लीजिए, फिर Submit दबाइए।
```

## Clip 9 → PDF step 12 ("Account created Successfully")
Picture: "Account created Successfully", OK.

```
Step 9. [cheerfully] Portal बताएगा: Account created Successfully. [short pause] OK दबाइए। आपका e-invoice API login बन गया।
```

## Clip 10 → done ("All set, Boss!")
Picture: "All set, Boss!", enter it in E-Way Easy.

```
[excited] बस, हो गया बॉस! [short pause] [warmly] अब E-Way Easy में वापस आइए। Dashboard पर वही company चुनिए, फिर E-invoice में Add login दबाइए। [short pause] वही API username और password डालिए, और Save and check login दबाइए। हम portal से check करके आपको बता देंगे।
```

---

Total: about 1½ to 2 minutes. Each picture stays on screen until its clip ends, then the next one comes.
