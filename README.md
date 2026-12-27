# موقع الملتقى العلمي السابع عشر (SF17)

موقع تسجيل المشاركات ومراجعتها للملتقى العلمي 17 بجامعة الملك سعود.

![المطلوب من الجامعة: تحويل قواعد البيانات إلى SQL وتحويل خدمات Backend إلى Laravel](docs/university-requirement.svg)

## التقنيات الحالية

| الطبقة | التقنية |
|---|---|
| الواجهة | HTML وJavaScript، مع Tailwind في صفحة التسجيل |
| الخلفية | Google Apps Script (V8) |
| قاعدة البيانات | Firebase Realtime Database |
| الحسابات | Firebase Authentication (Identity Toolkit) |
| المرفقات | Google Drive |

## هيكل المشروع

```
.
├── home.html            الصفحة الرئيسية
├── web/
│   ├── index.html       تسجيل المشاركة
│   ├── html/            login.html · dashboard.html
│   ├── js/              config.js · catalog.js
│   └── data/            home.json
├── apps-script/         الخلفية
├── img/                 sf17-logo.png · sf17-logo2.png
├── thmanyahsans/        خط ثمانية سانس (otf و woff2)
├── tools/               patch-code-gs.js
├── tests/               quota.test.js
└── test.sql             فارغ
```

## ملفات الخلفية

| الملف | الوظيفة |
|---|---|
| `code.gs` | التسجيل ورفع المرفقات وقائمة الإدارة |
| `Workflow.gs` | نقطة الدخول `doPost`، والمراجعة، والإسناد، والسجل، والبريد |
| `Catalog.gs` | المحاور والمسارات والملفات المطلوبة (مطابق لـ `web/js/catalog.js`) |
| `Quota.gs` | التحقق من الهوية وحد المشاركات |
| `Accounts.gs` | إنشاء الحسابات والأدوار |
| `sf17-accounts.gs` | تعديل الحسابات وحذفها وسجل الدخول |
| `sf17-mfa.gs` | التحقق بخطوتين |
| `Diagnose.gs` | فحص الأعطال |
| `appsscript.json` | إعدادات المشروع وصلاحياته |

## المحاور والمسارات

| المحور | المسارات (الرمز) |
|---|---|
| الأبحاث العلمية (A) | العلوم الصحية (AC)، الأساسية والهندسية (AA)، الإنسانية والاجتماعية (AB) |
| الابتكارات (B) | البكالوريوس (BA)، الدراسات العليا (BB) |
| الموهبة والإبداع (C) | الأفلام الوثائقية (CD)، الإلقاء والخطابة (CB)، القصة القصيرة (CC)، الرسم والتصوير (CA)، التصميم الجرافيكي (CE)، الحرف التراثية (CF) |
| المحور الخاص (S) | بدون مسارات |

## قواعد العمل

- البريد المقبول: `ksu.edu.sa` و `student.ksu.edu.sa`.
- حد المشاركات للشخص 4، ولا يتكرر المسار نفسه، ويشمل ذلك أعضاء الفريق.
- الهوية الوطنية لا تُخزن كنص صريح في فهرس الحصص، بل كبصمة HMAC-SHA256.
- الأدوار: `user` و `reference` و `admin` و `superadmin`.
- حالات المشاركة: `Submitted` ← `Under Review` ← `Approved` أو `Rejected` أو `Requires Modification` ← `Resubmitted` ← `Under Review`.

## خدمات Backend

كلها طلبات `POST` لرابط واحد، ويحدد الحقل `action` العملية.

| المجموعة | العمليات |
|---|---|
| التسجيل | `check` `register` `status` `uploadStart` `chunk` |
| الإدارة | `adminList` `adminRetry` `auditList` |
| الحسابات | `acctCreate` `acctSetRole` `acctActive` `acctList` `acctUpdate` `acctDelete` |
| المراجعة | `rvAssign` `rvAct` `rvReviewers` |
| لوحة التحكم | `sf17Caps` `sf17List` `sf17GeoLog` |
| التحقق | `mfaStart` `mfaStatus` `mfaLogout` `otpSend` `otpVerify` `totpSetup` `totpConfirm` `totpVerify` `totpDisable` |
| الشروط | `termsAccept` `termsBump` |

## هيكل البيانات الحالي

| المسار | المحتوى |
|---|---|
| `participations/{number}` | سجل المشاركة |
| `users/{uid}` | المستخدمون |
| `system/counters` | تسلسل أرقام الطلبات |
| `system/quota` | حصص المشاركين |
| `system/reviewers` | المراجعون |
| `system/submissions` | منع تكرار الإرسال |
| `system/registrants` | منع تكرار التسجيل |
| `system/uploads` | جلسات الرفع |
| `system/audit` | سجل العمليات |

## خطة التحويل المقترحة

### قواعد البيانات إلى SQL

الجداول المقترحة: `users`، `tracks`، `participations`، `participation_members`، `attachments`، `review_histories`، `audit_logs`، `upload_sessions`.

- يُفرض منع تكرار المسار بقيد فريد على (بصمة الهوية، رمز المسار).
- يُفرض حد الأربع مشاركات داخل Transaction.

### الخلفية إلى Laravel

| الحالي | البديل في Laravel |
|---|---|
| `doPost` و `action` | مسارات REST في `routes/api.php` |
| Firebase Authentication | Sanctum |
| الأدوار | Policies و Gates |
| `Quota.gs` | Service مع Database Transaction |
| `Workflow.gs` | Services و Events |
| البريد | Mailables و Queues |
| Google Drive | Laravel Storage |

## التشغيل والاختبار

- الموقع: يُنشر جذر المستودع كما هو لأن المسارات تبدأ من `/`.
- الخلفية: تُرفع ملفات `apps-script/` وتُنشر Web app، ثم يوضع رابطها في `web/js/config.js`.
- خصائص السكربت: `ID_PEPPER` و `FIREBASE_API_KEY` و `FIREBASE_PROJECT_ID` و `FIREBASE_DB_URL` و `APP_BASE_URL` و `SUPERADMIN_EMAIL` و `SUPERADMIN_NAME`.
- أول تشغيل: نفّذ `setup()` ثم `bootstrapSuperAdmin()`.
- الاختبار: `node tests/quota.test.js`

> لا تُرفع كلمات المرور أو قيمة `ID_PEPPER` أو بيانات المشاركين إلى المستودع.
