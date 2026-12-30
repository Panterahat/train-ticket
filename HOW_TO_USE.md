# How to Use — BD Rail Matrix

## Visual Install Walkthrough

![BD Rail Matrix Install Walkthrough](./docs/how-to-install.svg)

## Visual Usage Preview

![BD Rail Matrix Usage Preview](./docs/how-to-use.svg)

---

## English Guide

### Installation

1. Open [GitHub Releases](https://github.com/hredhayxz/BD-Rail-Matrix-EXT/releases) and download the **built** archive for your browser (**do NOT download `Source code (zip)`**):
   - **Chrome / Edge / Brave (Chromium)**: `bd-rail-matrix-chrome-edge-brave-v0.0.1.zip`
   - **Firefox**: `bd-rail-matrix-firefox-v0.0.1.zip`
2. **Chrome / Edge / Brave** (click the copy icon on the code block):
   - Extract the downloaded zip file.
   - Open your extensions page and enable **Developer mode**:

```text
chrome://extensions
```

```text
edge://extensions
```

```text
brave://extensions
```

- Click **Load unpacked** and select the extracted folder.

3. **Firefox**:
   - Open the temporary add-on page:

```text
about:debugging#/runtime/this-firefox
```

- Click **Load Temporary Add-on...** and select `bd-rail-matrix-firefox-v0.0.1.zip` (or `dist-firefox/manifest.json`).

### Usage

1. Open **BD Rail Matrix** dashboard. It runs in **Guest Mode (No Sign-In Required)** by default!
2. Select a train. Station routes and running days sync automatically from the live API.
3. Choose **From** and **To** stations to scan only the required corridor and reduce API calls.
4. Open the date picker and choose a valid date within the **10-day advance booking window**. Off days are marked `OFF` and disabled.
5. Click **Scan Matrix**. Requests are sent sequentially with safe pacing to avoid rate limits.
6. Switch between available seat classes using the filter pills (cached results update immediately without extra requests).
7. Click any forward route cell to inspect 2-leg split-ticket options and direct booking links on `eticket.railway.gov.bd`.
8. Use **Export CSV** or **Copy Matrix** to save or share the table.

### Optional: Connect Official Account Session (1-Click Bookmarklet)

If you wish to attach your official account headers, click **Connected / Set Session**:
1. Drag the **⚡ 🚆 Sync BD Rail Session** button to your browser's Bookmarks Bar (or copy code).
2. Open [https://eticket.railway.gov.bd/](https://eticket.railway.gov.bd/) and sign in.
3. Click the saved **Sync BD Rail Session** bookmark in your browser bookmarks bar once.
4. If your official account session ever expires, BD Rail Matrix automatically transitions back to **Guest Mode** seamlessly without interrupting your matrix scan!

### Matrix Cell Legend

- **Green**: 10 or more available seats
- **Amber**: 1 to 9 seats remaining
- **Red**: 0 seats (sold out)
- **Dash (`—`)**: Valid forward pair with no ticket allocation returned by the API
- **Cross (`✕`)**: Invalid route (same station or reverse direction)

---

## বাংলা নির্দেশিকা

### ইনস্টলেশন

1. [GitHub Releases](https://github.com/hredhayxz/BD-Rail-Matrix-EXT/releases) থেকে আপনার ব্রাউজারের ফাইলটি ডাউনলোড করুন:
   - **Chrome / Edge / Brave (Chromium)**: `bd-rail-matrix-chrome-edge-brave-v0.0.1.zip`
   - **Firefox**: `bd-rail-matrix-firefox-v0.0.1.zip`
2. **Chrome / Edge / Brave**:
   - ডাউনলোড করা zip ফাইলটি এক্সট্রাক্ট করুন।
   - `chrome://extensions` (বা `edge://extensions`) ওপেন করে **Developer mode** চালু করুন।
   - **Load unpacked** ক্লিক করে এক্সট্রাক্ট করা ফোল্ডারটি সিলেক্ট করুন।
3. **Firefox**:
   - `about:debugging#/runtime/this-firefox` ওপেন করুন।
   - **Load Temporary Add-on...** ক্লিক করে `bd-rail-matrix-firefox-v0.0.1.zip` (বা `dist-firefox/manifest.json`) সিলেক্ট করুন।

### সেশন কানেক্ট করার উপায় (১-ক্লিক বুকমার্কলেট বা ডেভটুলস)

#### পদ্ধতি ১: ১-ক্লিক বুকমার্কলেট (সহজ — F12 ডেভটুলস লাগবে না!)
১. **BD Rail Matrix** ওয়েবাসাইটে **Disconnected - Set Session** বাটনে ক্লিক করুন।
২. **⚡ 🚆 Sync BD Rail Session** বাটনটি টেনে আপনার ব্রাউজারের বুকমার্কবারে সেভ করুন (অথবা **Copy Bookmarklet Code** বাটনে ক্লিক করে বুকমার্ক তৈরি করুন)।
৩. [https://eticket.railway.gov.bd/](https://eticket.railway.gov.bd/) ওয়েবসাইটে গিয়ে আপনার অ্যাকাউন্টে লগইন করুন।
৪. ব্রাউজারের বুকমার্কবার থেকে সেভ করা **Sync BD Rail Session** বুকমার্কে ১-ক্লিক করুন।
৫. আপনার সেশন নিরাপদ URL হ্যাশ (`#session=...`) এর মাধ্যমে মাত্র ১ ক্লিকে BD Rail Matrix এ কানেক্ট হয়ে যাবে!

#### পদ্ধতি ২: ম্যানুয়াল ডেভটুলস কনসোল কোড
১. [https://eticket.railway.gov.bd/](https://eticket.railway.gov.bd/) ওপেন করে লগইন করুন।
২. BD Rail Matrix সেশন মোডাল থেকে **Copy Helper Snippet** এ ক্লিক করুন।
৩. `eticket.railway.gov.bd` ট্যাবে `F12` চেপে Console এ পেস্ট করে Enter চাপুন।
৪. কপি হওয়া JSON আউটপুটটি BD Rail Matrix এর কুইক-পেস্ট বক্সে পেস্ট করুন।

### ব্যবহারের নিয়ম

১. **BD Rail Matrix** ড্যাশবোর্ডে **Connected** স্ট্যাটাস নিশ্চিত করুন।
২. ট্রেন সিলেক্ট করুন। স্টেশন রুট এবং চলাচলের দিন API থেকে অটোমেটিক লোড হবে।
৩. শুধু প্রয়োজনীয় **From** এবং **To** স্টেশন বেছে নিলে অপ্রয়োজনীয় API কল কমে যাবে।
৪. ক্যালেন্ডার থেকে আজ থেকে সর্বোচ্চ **১০ দিনের** মধ্যে একটি রানিং তারিখ বেছে নিন। অফ-ডে তারিখগুলো `OFF` এবং disabled থাকে।
৫. **Scan Matrix** বাটনে ক্লিক করুন। রেট-লিমিট এড়াতে রিকোয়েস্ট ধীরে ও নিরাপদে পাঠানো হয়।
৬. স্ক্যান শেষ হলে ক্লাস পিল পরিবর্তন করে নতুন কোনো API কল ছাড়াই অন্য ক্লাসের সিট দেখতে পারবেন।
৭. যেকোনো সেলে ক্লিক করলে 2-leg split-ticket বিকল্প এবং অফিসিয়াল বুকিং লিংক দেখাবে।
৮. প্রয়োজনে **Export CSV** বা **Copy Matrix** ব্যবহার করুন।

### ম্যাট্রিক্স চিহ্নের অর্থ

- **সবুজ**: ১০ বা তার বেশি সিট খালি
- **হলুদ**: ১ থেকে ৯টি সিট খালি
- **লাল**: ০ সিট (Sold Out)
- **ড্যাশ (`—`)**: বৈধ রুট, কিন্তু API-তে টিকিট বরাদ্দ পাওয়া যায়নি
- **ক্রস (`✕`)**: অসম্ভব রুট (একই স্টেশন বা উল্টো দিক)
